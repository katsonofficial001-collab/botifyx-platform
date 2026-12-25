#!/usr/bin/env bash
# Upload this folder to a GitHub repo using a personal access token (no OAuth).
# Usage:  export GITHUB_TOKEN=ghp_xxx   (or github_pat_xxx)
#         ./push-to-github.sh [repo-name]      default repo name: botifyx
# The token is read from the environment (or asked for silently), is never written
# to disk, and is never stored in the git remote URL.
set -euo pipefail
cd "$(dirname "$0")"
REPO="${1:-botifyx}"

TOKEN="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
if [ -z "$TOKEN" ]; then
  read -rsp "GitHub token (input hidden): " TOKEN; echo
fi
[ -n "$TOKEN" ] || { echo "No token given."; exit 1; }

api() { curl -sS -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" "$@"; }

USER_LOGIN="$(api https://api.github.com/user | sed -n 's/.*"login": *"\([^"]*\)".*/\1/p' | head -n1)"
[ -n "$USER_LOGIN" ] || { echo "GitHub rejected the token. Check it and its permissions."; exit 1; }
echo "Logged in as $USER_LOGIN"

CODE="$(api -o /tmp/gh_create.json -w '%{http_code}' -X POST https://api.github.com/user/repos \
  -d "{\"name\":\"$REPO\",\"private\":true,\"description\":\"Botifyx\"}")"
case "$CODE" in
  201) echo "Created private repo $USER_LOGIN/$REPO" ;;
  422) echo "Repo $USER_LOGIN/$REPO already exists, pushing to it" ;;
  *)   echo "Could not create the repo (HTTP $CODE). If the repo already exists on github.com, re-run; otherwise give the token repo-creation permission."; cat /tmp/gh_create.json; echo ;;
esac
rm -f /tmp/gh_create.json

[ -d .git ] || git init -q -b main
git add -A
git -c user.name="${GIT_AUTHOR_NAME:-$USER_LOGIN}" -c user.email="${GIT_AUTHOR_EMAIL:-$USER_LOGIN@users.noreply.github.com}" commit -q -m "Botifyx" 2>/dev/null || echo "Nothing new to commit"

AUTH="$(printf 'x-access-token:%s' "$TOKEN" | base64 | tr -d '\n')"
git -c http.extraheader="AUTHORIZATION: basic $AUTH" push -u "https://github.com/$USER_LOGIN/$REPO.git" HEAD:main
echo "Done: https://github.com/$USER_LOGIN/$REPO"
