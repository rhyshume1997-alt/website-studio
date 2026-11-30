#!/usr/bin/env bash
# Runs one npm script, keeps its exit status, and adds a short, sanitised result to the job
# summary: the pass/fail counts and the names of failing tests only. No logs, paths, environment
# or test artefacts leave the runner (nothing is uploaded).
#
# Usage: run-suite.sh <label> <npm script>
set -uo pipefail
label="$1"
script="$2"
out="${RUNNER_TEMP:?}/suite-${script//[:\/]/-}.txt"
npm run "$script" > "$out" 2>&1
status=$?
tail -n 60 "$out"
{
  echo "### ${label}: $([ $status -eq 0 ] && echo PASS || echo "FAIL (exit $status)")"
  grep -E '^# (tests|pass|fail|cancelled|skipped) ' "$out" | sed 's/^# /- /' || true
  failing="$(grep -E '^not ok ' "$out" | sed -E 's/^not ok [0-9]+ - /- failing: /' | cut -c1-200 || true)"
  [ -n "$failing" ] && echo "$failing"
  echo
} >> "${GITHUB_STEP_SUMMARY:?}"
exit $status
