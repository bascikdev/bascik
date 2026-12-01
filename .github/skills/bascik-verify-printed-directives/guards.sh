#!/bin/sh
# Runs the printed-directive check once per guard mutation
# (guards.vitest.config.mjs), all at once, and prints the tests each
# mutation fails. Logs go to a temporary folder, never into the repository.
# Usage, from the repository root, with the .nvmrc Node:
#   .github/skills/bascik-verify-printed-directives/guards.sh none no-e1a ...
# DIRECTIVE_GUARD_INCLUDE=src/lib/output-directives.test.ts runs a unit test
# file instead of the check.
set -u
here=$(cd "$(dirname "$0")" && pwd)
logs=$(mktemp -d "${TMPDIR:-/tmp}/bascik-directive-guards.XXXXXX")
cd "$here/../../../pkg" || exit 1
for mutant in "$@"; do
  DIRECTIVE_GUARD_MUTANT=$mutant npx vitest run --config "$here/guards.vitest.config.mjs" >"$logs/$mutant.txt" 2>&1 &
done
wait
for mutant in "$@"; do
  echo "== $mutant: $(grep -E '^ +Tests ' "$logs/$mutant.txt" | tr -s ' ')"
  grep -E '^ +(×|✗) ' "$logs/$mutant.txt" | sed -E 's/ [0-9]+ms$//' | sort -u
  grep -E 'occurs [0-9]+ times|unknown DIRECTIVE' "$logs/$mutant.txt" | head -2
done
echo "logs: $logs"
