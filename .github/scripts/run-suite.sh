#!/usr/bin/env bash
# Runs one npm script, keeps its exit status, and reports a short result.
#
# What is written where (all of it from synthetic fixtures; nothing is uploaded):
#   - GitHub's job log: for test suites, only the test result lines ("ok" / "not ok", the counts)
#     and the diagnostics of failing tests; for other commands (typecheck, licences, UI build),
#     the last 40 lines. Long token-like strings (40+ letters, digits, "-" or "_") are replaced by
#     [redacted] first, as a precaution.
#   - The job summary: pass/fail counts and the names of failing tests only.
# The full output stays on the runner, which GitHub discards after the job.
#
# Usage: run-suite.sh <label> <npm script>
set -uo pipefail
label="$1"
script="$2"
out="${RUNNER_TEMP:?}/suite-${script//[:\/]/-}.txt"
npm run "$script" > "$out" 2>&1
status=$?
redact() { sed -E 's/[A-Za-z0-9_-]{40,}/[redacted]/g'; }
if grep -q '^TAP version' "$out"; then
  awk '
    /^not ok / { failing = 1; print; next }
    /^ok /     { failing = 0; print; next }
    /^# Subtest/ { failing = 0; next }
    failing && /^  / { print; next }
    /^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) / { print }
  ' "$out" | redact | head -n 400
else
  tail -n 40 "$out" | redact
fi
{
  echo "### ${label}: $([ $status -eq 0 ] && echo PASS || echo "FAIL (exit $status)")"
  grep -E '^# (tests|pass|fail|cancelled|skipped) ' "$out" | sed 's/^# /- /' || true
  failing="$(grep -E '^not ok ' "$out" | sed -E 's/^not ok [0-9]+ - /- failing: /' | redact | cut -c1-200 || true)"
  [ -n "$failing" ] && echo "$failing"
  echo
} >> "${GITHUB_STEP_SUMMARY:?}"
exit $status
