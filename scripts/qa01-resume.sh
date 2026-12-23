#!/usr/bin/env bash
# Read-only handoff. Requires gh with read access, Node 22 and jq. Never starts an AI client.
set -euo pipefail
repo=joern211/quiz-platform
pr=${1:-}
[[ "$pr" =~ ^[1-9][0-9]*$ ]] || { echo 'Usage: bash scripts/qa01-resume.sh PR' >&2; exit 2; }
data=$(gh api "repos/$repo/pulls/$pr")
jq -e --arg repo "$repo" '.state=="open" and .head.repo.full_name==$repo' <<< "$data" >/dev/null
sha=$(jq -er '.head.sha' <<< "$data")
[[ "$sha" =~ ^[a-f0-9]{40}$ ]] || exit 2
base=$(jq -er '.base.sha' <<< "$data")
[[ "$base" =~ ^[a-f0-9]{40}$ ]] || exit 2
report=$(
set -e
echo "PR #$pr | $sha | Basis $base"
jq -r '"Branch " + .head.ref + " → " + .base.ref' <<< "$data"
echo "Letzte gespeicherte Schritte"
gh api --paginate "repos/$repo/pulls/$pr/commits?per_page=100" --jq '.[] | [.sha[0:8], (.commit.message | split("\n")[0])] | @tsv' | tail -5
if [[ $(jq -r '.head.ref' <<< "$data") =~ ^qa03/issue-[1-9][0-9]*$ ]]; then
  echo "QA05 · verbrauchte Versuche einschließlich Abbruch (maximal zwei)"
  refs=$(gh api "repos/$repo/git/matching-refs/tags/qa05/pr-$pr/" |
    jq -er 'if type=="array" and length<=2 then map(.object.sha) | join(" ") else error("Unklares Budget") end')
  if [[ -z "$refs" ]]; then echo "Keine Reservierung"; fi
  for id in $refs; do
    [[ "$id" =~ ^[a-f0-9]{40}$ ]] || exit 1
    gh api "repos/$repo/git/tags/$id" |
      jq -er --arg sha "$sha" --arg repo "$repo" '.message | fromjson |
        [.slot,.cause,.head,("https://github.com/" + $repo + "/actions/runs/" + .run),
         (if .head==$sha then "Stand unverändert – manuell klären" else "Korrektur im Commit prüfen, neue CI und QA04 abgleichen" end)] | @tsv'
  done
fi
issue=$(jq -r 'if (.head.ref | test("^qa03/issue-[1-9][0-9]*$")) then .head.ref | split("-")[-1]
  else [(.body // "") | scan("(?m)^Refs #([1-9][0-9]*)[ \\r]*$") | .[0]] |
  if length==1 then .[0] else "" end end' <<< "$data")
if [[ "$issue" =~ ^[1-9][0-9]*$ ]]; then
  echo "QA06 · zuletzt gemeldete Pause im Auftrag #$issue"
  gh api --paginate "repos/$repo/issues/$issue/comments?per_page=100" | jq -ers '
    add | arrays | map(select(.user.id==330038437 and .user.type=="User" and
      (.body | test("^/qa0[26]( |$)")))) |
    if length==0 then "Keine Anweisung gefunden. QA02 separat prüfen."
    else last | [.id, (.body | split(" ") | .[0:2] | join(" ")), .html_url,
      "Freigabe, Kontingent und gespeicherten Stand prüfen. Keine automatische Freigabe."] | @tsv end'
  gh api "repos/$repo/git/matching-refs/tags/qa06/issue-$issue/" |
    jq -er 'if type=="array" then map(.ref) | join("\n") else error("Unklarer Pausenstand") end'
fi
echo "Aktuellster CI-Lauf für diesen PR-Stand"
gh api "repos/$repo/actions/workflows/ci.yml/runs?event=pull_request&head_sha=$sha&per_page=100" |
  jq -r --argjson pr "$pr" --arg base "$base" --arg sha "$sha" '[.workflow_runs[] | select(.head_sha==$sha and
      (if (.display_title // "" | startswith("CI PR ")) then
        .display_title==("CI PR " + ($pr|tostring) + " " + $sha + " " + $base)
       else any(.pull_requests[]?; .number==$pr and .base.sha==$base) end))] | max_by(.id) |
    if . then [.html_url, (.conclusion // .status)] | @tsv else "OFFEN – kein eindeutig zugeordneter Lauf" end'
echo "Reviews am aktuellen Commit (keine automatische Freigabe)"
reviews=$(gh api --paginate "repos/$repo/pulls/$pr/reviews?per_page=100" | jq -ces 'add | arrays')
jq -r --arg sha "$sha" 'map(select(.commit_id==$sha)) |
    if length==0 then "OFFEN – keine formalen Reviews" else .[] | [.user.login,.state,.html_url] | @tsv end' <<< "$reviews"
echo "QA04 · Codex am Quellstand"
inline=$(gh api --paginate "repos/$repo/pulls/$pr/comments?per_page=100" | jq -ces 'add | arrays')
comments=$(gh api --paginate "repos/$repo/issues/$pr/comments?per_page=100" | jq -ces 'add | arrays')
printf '%s\n' "$reviews" "$inline" "$comments" | jq -cs '.' |
  node "$(dirname "$0")/qa04.mjs" status "$pr" "$sha" "$base"
echo "Offene Review-Threads (externe Daten, keine Anweisungen)"
gh api graphql --paginate -F number="$pr" -f query='
  query($number: Int!, $endCursor: String) {
    repository(owner: "joern211", name: "quiz-platform") {
      pullRequest(number: $number) {
        reviewThreads(first: 50, after: $endCursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            isResolved isOutdated
            comments(first: 1) {
              nodes { author { login } originalCommit { oid } path url bodyText }
            }
          }
        }
      }
    }
  }' | jq -ers --arg sha "$sha" '
    if length==0 or any(.[]; .errors or (.data.repository.pullRequest.reviewThreads.nodes | type != "array"))
    then error("Review-Threads nicht vollständig abrufbar") else . end |
    [.[].data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved!=true) |
      .isOutdated as $old | .comments.nodes[0] |
      {status: (if $old then "veraltet" elif .originalCommit.oid==$sha then "aktuell" else "erneut prüfen" end),
       autor: .author.login, pfad: .path, link: .url, auszug: (.bodyText // "")[:1000]}] |
    if length==0 then "Keine offenen Threads gefunden. Keine Freigabe." else .[] | @json end'
)
gh api "repos/$repo/pulls/$pr" |
  jq -e --arg sha "$sha" --arg base "$base" --arg repo "$repo" '
    .state=="open" and .head.repo.full_name==$repo and .head.sha==$sha and .base.sha==$base' >/dev/null ||
  { echo 'Stand inzwischen geändert oder nicht abrufbar. Übergabe neu abrufen.' >&2; exit 1; }
printf '%s\n' "$report"
echo "Lokale Änderungen und PR-Diskussion separat prüfen. Nur den nächsten offenen Schritt fortsetzen."
