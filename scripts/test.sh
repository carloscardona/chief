#!/bin/sh
# Every test suite (server/*.test.ts), after a typecheck. Each suite uses its own temporary
# CHIEF_HOME, so nothing here touches your real ~/.chief. Exit status is non-zero if anything failed.
cd "$(dirname "$0")/.." || exit 1
# Suites make their temporary homes under TMPDIR: give this run its own, removed at the end.
TMPDIR=$(mktemp -d "${TMPDIR:-/tmp}/chief-tests.XXXXXX") || exit 1
export TMPDIR
trap 'rm -rf "$TMPDIR"' EXIT
failed=""
printf 'typecheck… '
if npx tsc --noEmit; then echo ok; else echo FAILED; failed="typecheck"; fi
printf 'format… '
if npx prettier --check server shared src >/dev/null 2>&1; then echo ok; else echo 'FAILED (run npm run format)'; failed="$failed format"; fi
for f in server/*.test.ts; do
  name=$(basename "$f" .test.ts)
  out=$(npx tsx "$f" 2>&1)
  code=$?
  passed=$(printf '%s\n' "$out" | grep -c '^ok')
  bad=$(printf '%s\n' "$out" | grep -c '^FAIL')
  skipped=$(printf '%s\n' "$out" | grep -c '^skip')
  if [ "$code" -eq 0 ] && [ "$bad" -eq 0 ]; then
    if [ "$skipped" -gt 0 ]; then printf '%-12s ok (%s checks, %s skipped)\n' "$name" "$passed" "$skipped"; else printf '%-12s ok (%s checks)\n' "$name" "$passed"; fi
    # A check that can't run here (macOS only, say) says why.
    printf '%s\n' "$out" | grep -E '^skip' | sed 's/^/    /'
  else
    printf '%-12s FAILED (%s failed, exit %s)\n' "$name" "$bad" "$code"
    printf '%s\n' "$out" | grep -E '^FAIL' | sed 's/^/    /'
    failed="$failed $name"
  fi
done
if [ -n "$failed" ]; then echo "Failed:$failed"; exit 1; fi
echo "All passed."
