#!/usr/bin/env bash
# Read-only handoff. No local checkout, subscription or model required.
set -euo pipefail
repo=joern211/quiz-platform
pr=${1:-}
[[ "$pr" =~ ^[1-9][0-9]*$ ]] || { echo 'Usage: bash scripts/qa01-resume.sh PR' >&2; exit 2; }
data=$(gh api "repos/$repo/pulls/$pr")
jq -e --arg repo "$repo" '.state=="open" and .head.repo.full_name==$repo' <<< "$data" >/dev/null
sha=$(jq -er '.head.sha' <<< "$data")
[[ "$sha" =~ ^[a-f0-9]{40}$ ]] || exit 2
echo "PR #$pr | $sha"
jq -r '"Branch " + .head.ref + " → " + .base.ref' <<< "$data"
echo "Letzte gespeicherte Schritte"
gh api --paginate "repos/$repo/pulls/$pr/commits?per_page=100" --jq '.[] | [.sha[0:8], (.commit.message | split("\n")[0])] | @tsv' | tail -5
echo "Aktuellster CI-Lauf für diesen PR-Stand"
gh api "repos/$repo/actions/workflows/ci.yml/runs?event=pull_request&head_sha=$sha&per_page=100" |
  jq -r --argjson pr "$pr" '[.workflow_runs[] | select(any(.pull_requests[]?; .number==$pr))] | max_by(.id) |
    if . then [.html_url, (.conclusion // .status)] | @tsv else "OFFEN – kein eindeutig zugeordneter Lauf" end'
echo "Reviews am aktuellen Commit (keine automatische Freigabe)"
gh api --paginate "repos/$repo/pulls/$pr/reviews?per_page=100" |
  jq -rs --arg sha "$sha" 'add | map(select(.commit_id==$sha)) |
    if length==0 then "OFFEN – keine formalen Reviews" else .[] | [.user.login,.state,.html_url] | @tsv end'
[[ $(gh api "repos/$repo/pulls/$pr" --jq .head.sha) == "$sha" ]] ||
  { echo 'Stand inzwischen geändert. Übergabe neu abrufen.' >&2; exit 1; }
echo "Offene PR-Kommentare und lokale Änderungen separat prüfen. Nur den nächsten offenen Schritt fortsetzen."
