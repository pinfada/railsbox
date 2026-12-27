#!/usr/bin/env bash
# stdout est réservé au plan de construction. Le résumé ne reçoit que le rapport.
set -eu
rapport=$(mktemp)
trap 'rm -f "$rapport"' EXIT
code=0
node tools/build-v86-image/manifest-to-args.mjs "$1" "$3" --base "$2" 2>"$rapport" || code=$?
cat "$rapport" >&2
{
  case "$code" in
    0) echo "### Compatibilité — aucun blocage détecté"
       echo
       echo "Vérifiez les avertissements et les données embarquées avant de publier." ;;
    1) echo "### Construction refusée — corrigez les blocages puis relancez le diagnostic" ;;
    *) echo "### Analyse impossible — vérifiez le dossier de l’application" ;;
  esac
  echo
  sed 's/^/    /' "$rapport"
  echo
} >> "$GITHUB_STEP_SUMMARY"
exit "$code"
