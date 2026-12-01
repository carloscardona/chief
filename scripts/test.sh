#!/bin/sh
# Every test suite (server/*.test.ts), after a typecheck. Each suite uses its own temporary
# CHIEF_HOME, so nothing here touches your real ~/.chief. Exit status is non-zero if anything failed.
cd "$(dirname "$0")/.." || exit 1
# Suites make their temporary homes under TMPDIR: give this run its own, removed at the end.
TMPDIR=$(mktemp -d "${TMPDIR:-/tmp}/chief-tests.XXXXXX") || exit 1
export TMPDIR
trap 'rm -rf "$TMPDIR"' EXIT
failed=""
# A suite gets SUITE_LIMIT seconds (default 300). Node sometimes freezes on exit after a suite has
# finished; without a limit that stalls the whole run. A suite past it is stopped, with everything it
# started, and counted as failed.
LIMIT=${SUITE_LIMIT:-300}
kill_tree() {
  for c in $(pgrep -P "$1"); do kill_tree "$c"; done
  kill -9 "$1" 2>/dev/null
}
run_suite() {
  ./node_modules/.bin/tsx "$1" >"$TMPDIR/suite.out" 2>&1 &
  pid=$!
  ticks=0
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$ticks" -ge $((LIMIT * 5)) ]; then
      kill_tree "$pid"
      wait "$pid" 2>/dev/null
      echo "TIMEOUT"
      return 124
    fi
    sleep 0.2
    ticks=$((ticks + 1))
  done
  wait "$pid"
}
printf 'typecheck… '
if npx tsc --noEmit; then echo ok; else echo FAILED; failed="typecheck"; fi
printf 'format… '
if npx prettier --check server shared src >/dev/null 2>&1; then echo ok; else echo 'FAILED (run npm run format)'; failed="$failed format"; fi
for f in server/*.test.ts; do
  name=$(basename "$f" .test.ts)
  timeout=$(run_suite "$f")
  code=$?
  out=$(cat "$TMPDIR/suite.out")
  passed=$(printf '%s\n' "$out" | grep -c '^ok')
  bad=$(printf '%s\n' "$out" | grep -c '^FAIL')
  skipped=$(printf '%s\n' "$out" | grep -c '^skip')
  if [ "$code" -eq 0 ] && [ "$bad" -eq 0 ]; then
    if [ "$skipped" -gt 0 ]; then printf '%-12s ok (%s checks, %s skipped)\n' "$name" "$passed" "$skipped"; else printf '%-12s ok (%s checks)\n' "$name" "$passed"; fi
    # A check that can't run here (macOS only, say) says why.
    printf '%s\n' "$out" | grep -E '^skip' | sed 's/^/    /'
  else
    if [ "$timeout" = TIMEOUT ]; then
      printf '%-12s FAILED (stopped after %ss; %s checks had passed, %s failed)\n' "$name" "$LIMIT" "$passed" "$bad"
    else
      printf '%-12s FAILED (%s failed, exit %s)\n' "$name" "$bad" "$code"
    fi
    printf '%s\n' "$out" | grep -E '^FAIL' | sed 's/^/    /'
    failed="$failed $name"
  fi
done
if [ -n "$failed" ]; then echo "Failed:$failed"; exit 1; fi
echo "All passed."
