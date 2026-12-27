#!/usr/bin/env bash
# stdout est réservé au plan de construction. Le résumé ne reçoit que le rapport.
set -eu
exec node tools/demarrer.mjs "$1" --plan-ci "$2" "$3" "${4:-diagnostic}"
