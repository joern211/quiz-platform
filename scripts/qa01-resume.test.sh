#!/usr/bin/env bash
# Offline fixtures. Never invoke a local gh account.
set -euo pipefail
export head_id=$(printf 'a%.0s' {1..40})
export base_id=$(printf 'b%.0s' {1..40})
gh() {
  case "$*" in
    *graphql*)
      if [[ $mode == unavailable ]]; then echo '{"errors":[{}]}'; return; fi
      echo '{"data":{"repository":{"pullRequest":{"reviewThreads":{"nodes":[{"isResolved":true,"comments":{"nodes":[{"bodyText":"CLOSED"}]}}]}}}}}'
      echo '{"data":{"repository":{"pullRequest":{"reviewThreads":{"nodes":[{"isResolved":false,"isOutdated":false,"comments":{"nodes":[{"author":{"login":"reviewer"},"bodyText":"FIRST","originalCommit":{"oid":"'$head_id'"}}]}},{"isResolved":false,"isOutdated":true,"comments":{"nodes":[{"bodyText":"SECOND"}]}}]}}}}}'
      ;;
    *issues/12/comments*) echo '[{"id":123,"user":{"id":330038437,"type":"User"},"body":"/qa06 pause QA05 42 limit -"}]' ;;
    *git/matching-refs/tags/qa06/*) echo '[{"ref":"refs/tags/qa06/issue-12/pause-123"}]' ;;
    *git/matching-refs*) echo '[{"object":{"sha":"'$head_id'"}}]' ;;
    *git/tags*) jq -n --arg head "$head_id" '{message:({slot:1,cause:"Web tests",head:$head,run:"567"}|tojson)}' ;;
    *commits*) echo "abc test" ;;
    *reviews*) echo '[{"id":89,"user":{"type":"Bot","id":199175422,"login":"chatgpt-codex-connector[bot]"},"commit_id":"'$head_id'","state":"COMMENTED","submitted_at":"2026-01-01T10:00:00Z"}]' ;;
    *pulls/42/comments*) echo '[{"id":43,"user":{"type":"Bot","id":199175422,"login":"chatgpt-codex-connector[bot]"},"original_commit_id":"'$head_id'","pull_request_review_id":89}]' ;;
    *issues/42/comments*) echo '[]' ;;
    *runs*) echo '{"workflow_runs":[{"id":2,"head_sha":"'$head_id'","pull_requests":[{"number":42,"base":{"sha":"'$head_id'"}}],"conclusion":"success","html_url":"WRONG"},{"id":1,"head_sha":"'$head_id'","pull_requests":[{"number":42,"base":{"sha":"'$base_id'"}}],"conclusion":"failure","html_url":"RIGHT"}]}' ;;
    *pulls/42)
      if [[ $mode == moved && -e $marker ]]; then echo '{}'; return; fi
      touch "$marker"
      echo '{"state":"open","head":{"repo":{"full_name":"joern211/quiz-platform"},"ref":"qa03/issue-12","sha":"'$head_id'"},"base":{"ref":"main","sha":"'$base_id'"}}'
      ;;
    *) return 1 ;;
  esac
}
export -f gh
fixture=$(mktemp -d)
export marker="$fixture/seen"
trap 'rm -f "$marker"; rmdir "${marker%/*}"' EXIT
script=$(dirname "$0")/qa01-resume.sh
out=$(mode=ok bash "$script" 42)
[[ $out == *"Web tests"*runs/567*"Stand unverändert"* && $out == *"/qa06 pause"*pause-123* && $out == *RIGHT*failure*pullrequestreview-89* && $out != *WRONG* && $out != *CLOSED* && $out == *aktuell*FIRST*veraltet*SECOND* ]]
for scenario in moved unavailable; do
  rm -f "$marker"
  if mode=$scenario bash "$script" 42 >/dev/null 2>&1; then exit 1; fi
done
if mode=ok bash "$script" '42/invalid' >/dev/null 2>&1; then exit 1; fi
echo 'QA01 handoff checks passed'
