#!/usr/bin/env bash
# Verify the admin user-management flow (User Story 6) against a running
# server with a mocked S3 layer and the stub OpenID provider. Boots the e2e
# server on port 5175 with a file-backed SQLite database and in-memory mock
# object store, then exercises the /api/admin endpoints with curl: add
# users, sign in through the stub provider (first sign-in links the
# account), refuse a sign-in with no account, reset a user's sign-in
# (unlink and session revocation, then linking again), list/remove users,
# the last-admin and remove-self protections, non-admin 403s, and storage
# untouched by user removal.
set -euo pipefail

cd "$(dirname "$0")/.."
BASE_URL="http://localhost:5175"
ADMIN_COOKIE="jivedrive_session=admin-session"
ALICE_COOKIE="jivedrive_session=browse-session"
DB_FILE="$(mktemp -u /tmp/jivedrive-admin-verify.XXXXXX.db)"
FAILED=0

# Refuse to clobber a server that is already listening on 5175.
if curl -sf "$BASE_URL/healthcheck" >/dev/null 2>&1; then
  echo "A server is already running on $BASE_URL; stop it first." >&2
  exit 1
fi

# Start the e2e server (seeded DB + mock S3 + stub OpenID provider) on
# 5175 with a file-backed database so persistence can be inspected from
# outside the process.
JIVEDRIVE_PORT=5175 JIVEDRIVE_DB_PATH="$DB_FILE" bun run backend/src/e2eServer.ts &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null || true; rm -f "$DB_FILE"' EXIT

# Wait for the API to come up.
for _ in $(seq 1 50); do
  if curl -sf "$BASE_URL/healthcheck" >/dev/null 2>&1; then break; fi
  sleep 0.2
done
curl -sf "$BASE_URL/healthcheck" >/dev/null || {
  echo "e2e server did not start" >&2
  exit 1
}

# Generic check: run curl with the given method/path/cookie/body and
# compare the HTTP status.
check() {
  local label="$1" expected="$2" method="$3" path="$4" cookie="${5:-}" body="${6:-}"
  local tmp code
  tmp=$(mktemp)
  local args=(-s -o "$tmp" -w "%{http_code}" -X "$method" "$BASE_URL$path")
  if [[ -n "$cookie" ]]; then args+=(-b "$cookie"); fi
  if [[ -n "$body" ]]; then args+=(-H "Content-Type: application/json" -d "$body"); fi
  code=$(curl "${args[@]}")
  if [[ "$code" == "$expected" ]]; then
    printf 'PASS %-52s HTTP %s\n' "$label" "$code"
  else
    printf 'FAIL %-52s expected HTTP %s, got %s\n' "$label" "$expected" "$code"
    FAILED=1
  fi
  cat "$tmp"
  echo
  rm -f "$tmp"
}

# Sign in through the stub OpenID provider as a username: start the login
# (keeping the login cookie), submit the stub's form with the
# authorization request's parameters, and follow the redirect back to the
# callback. Prints "jivedrive_session=<token>" on success; otherwise
# prints the callback's redirect target (the sign-in page with an error).
sign_in() {
  local username="$1" jar authorize action query callback location
  jar=$(mktemp)
  authorize=$(curl -s -o /dev/null -w '%{redirect_url}' -c "$jar" \
    "$BASE_URL/auth/oidc/login")
  action="${authorize%%\?*}"
  query="${authorize#*\?}"
  callback=$(curl -s -o /dev/null -w '%{redirect_url}' -X POST "$action" \
    --data "$query&username=$username&decision=allow")
  location=$(curl -s -o /dev/null -w '%{redirect_url}' -b "$jar" -c "$jar" \
    "$callback")
  local token
  token=$(awk '$6 == "jivedrive_session" { print $7 }' "$jar")
  rm -f "$jar"
  if [[ -n "$token" ]]; then
    echo "jivedrive_session=$token"
  else
    echo "$location"
  fi
}

# Whether a user is listed with the given signInLinked value.
expect_linked() {
  local username="$1" linked="$2" users
  users=$(curl -s "$BASE_URL/api/admin/users" -b "$ADMIN_COOKIE")
  if jq -e ".users[] | select(.username == \"$username\" and .signInLinked == $linked)" >/dev/null <<<"$users"; then
    echo "PASS $username is listed with signInLinked=$linked"
  else
    echo "FAIL $username is not listed with signInLinked=$linked: $users"
    FAILED=1
  fi
}

# Whether a session cookie resolves to a username (or to nobody).
expect_me() {
  local label="$1" cookie="$2" username="$3" me
  me=$(curl -s "$BASE_URL/auth/me" -b "$cookie")
  if [[ "$username" == "null" ]]; then
    if jq -e ".user == null" >/dev/null <<<"$me"; then
      echo "PASS $label"
    else
      echo "FAIL $label: $me"
      FAILED=1
    fi
  elif jq -e ".user.username == \"$username\"" >/dev/null <<<"$me"; then
    echo "PASS $label"
  else
    echo "FAIL $label: $me"
    FAILED=1
  fi
}

# --- 1. Adding users -----------------------------------------------------
echo "== Adding users =="
check "add user zoe" 201 "POST" "/api/admin/users" "$ADMIN_COOKIE" \
  '{"username":"zoe","bucket":"jivedrive-prod","prefix":"users/zoe/"}'
check "add user yuri" 201 "POST" "/api/admin/users" "$ADMIN_COOKIE" \
  '{"username":"yuri","bucket":"jivedrive-prod","prefix":"users/yuri"}'
check "adding a taken username is refused" 409 "POST" "/api/admin/users" \
  "$ADMIN_COOKIE" '{"username":"zoe","bucket":"jivedrive-prod","prefix":"x/"}'
check "adding an invalid prefix is refused" 400 "POST" "/api/admin/users" \
  "$ADMIN_COOKIE" '{"username":"vic","bucket":"jivedrive-prod","prefix":"../x/"}'
expect_linked zoe false

# --- 2. Sign-in and linking ----------------------------------------------
echo "== Sign-in and linking =="
ZOE_SESSION=$(sign_in zoe)
expect_me "zoe's first sign-in starts a session" "$ZOE_SESSION" zoe
expect_linked zoe true
ZOE_SESSION_2=$(sign_in zoe)
expect_me "zoe signs in again by subject" "$ZOE_SESSION_2" zoe
NOBODY=$(sign_in nobody)
if [[ "$NOBODY" == *"error=no_account"* ]]; then
  echo "PASS a sign-in with no account is refused (error=no_account)"
else
  echo "FAIL expected a no_account refusal, got: $NOBODY"
  FAILED=1
fi
YURI_SESSION=$(sign_in yuri)
expect_me "yuri's first sign-in starts a session" "$YURI_SESSION" yuri

# --- 3. Sign-in reset ----------------------------------------------------
echo "== Sign-in reset =="
ZOE_ID=$(curl -s "$BASE_URL/api/admin/users" -b "$ADMIN_COOKIE" |
  jq -r '.users[] | select(.username == "zoe") | .id')
check "reset zoe's sign-in" 200 "DELETE" \
  "/api/admin/users/$ZOE_ID/sign-in-link" "$ADMIN_COOKIE"
expect_linked zoe false
expect_me "zoe's sessions end with the reset" "$ZOE_SESSION" null
expect_me "zoe's other session ends too" "$ZOE_SESSION_2" null
expect_me "other users' sessions are untouched" "$YURI_SESSION" yuri
ZOE_SESSION=$(sign_in zoe)
expect_me "zoe links again on her next sign-in" "$ZOE_SESSION" zoe
expect_linked zoe true
check "resetting an unknown user is 404" 404 "DELETE" \
  "/api/admin/users/no-such-user/sign-in-link" "$ADMIN_COOKIE"

# --- 4. Removal ----------------------------------------------------------
echo "== User removal =="
YURI_ID=$(curl -s "$BASE_URL/api/admin/users" -b "$ADMIN_COOKIE" |
  jq -r '.users[] | select(.username == "yuri") | .id')
ALICE_BEFORE=$(curl -s "$BASE_URL/api/files" -b "$ALICE_COOKIE")
check "remove non-admin user yuri" 204 "DELETE" \
  "/api/admin/users?id=$YURI_ID" "$ADMIN_COOKIE"

USERS=$(curl -s "$BASE_URL/api/admin/users" -b "$ADMIN_COOKIE")
if jq -e ".users[] | select(.username == \"yuri\")" >/dev/null <<<"$USERS"; then
  echo "FAIL removed user still listed: $USERS"
  FAILED=1
else
  echo "PASS removed user is gone from the user list"
fi
expect_me "removed user's session is invalid" "$YURI_SESSION" null

# Storage untouched: alice's listing is byte-identical after all the admin
# operations (removal of a user never touches storage objects, FR-014).
ALICE_AFTER=$(curl -s "$BASE_URL/api/files" -b "$ALICE_COOKIE")
if [[ "$ALICE_BEFORE" == "$ALICE_AFTER" ]]; then
  echo "PASS storage untouched: alice's listing is unchanged after user removal"
else
  echo "FAIL storage changed during admin flow"
  FAILED=1
fi

# Cannot remove yourself; cannot remove the last admin.
ADMIN_ID=$(jq -r '.users[] | select(.username == "admin") | .id' <<<"$USERS")
BODY=$(curl -s -X DELETE -b "$ADMIN_COOKIE" "$BASE_URL/api/admin/users?id=$ADMIN_ID")
if jq -e ".code == \"last_admin\"" >/dev/null <<<"$BODY"; then
  echo "PASS the single admin is protected as the last admin"
else
  echo "FAIL expected last_admin code, got: $BODY"
  FAILED=1
fi

# With a second admin present, removing yourself is refused as remove_self
# and removing the other admin is allowed.
check "add a second admin xander" 201 "POST" "/api/admin/users" \
  "$ADMIN_COOKIE" \
  '{"username":"xander","bucket":"jivedrive-prod","prefix":"users/xander/","isAdmin":true}'
XANDER_ID=$(curl -s "$BASE_URL/api/admin/users" -b "$ADMIN_COOKIE" |
  jq -r '.users[] | select(.username == "xander") | .id')
BODY=$(curl -s -X DELETE -b "$ADMIN_COOKIE" "$BASE_URL/api/admin/users?id=$ADMIN_ID")
if jq -e ".code == \"remove_self\"" >/dev/null <<<"$BODY"; then
  echo "PASS cannot remove yourself (remove_self) when another admin exists"
else
  echo "FAIL expected remove_self code, got: $BODY"
  FAILED=1
fi
check "remove the other admin" 204 "DELETE" \
  "/api/admin/users?id=$XANDER_ID" "$ADMIN_COOKIE"

# --- 5. Non-admin access is refused --------------------------------------
echo "== Non-admin access (FR-015) =="
check "non-admin GET users" 403 "GET" "/api/admin/users" "$ALICE_COOKIE"
check "non-admin POST users" 403 "POST" "/api/admin/users" "$ALICE_COOKIE" \
  '{"username":"nope","bucket":"b","prefix":"n/"}'
check "non-admin DELETE users" 403 "DELETE" "/api/admin/users?id=x" "$ALICE_COOKIE"
check "non-admin reset sign-in" 403 "DELETE" "/api/admin/users/x/sign-in-link" "$ALICE_COOKIE"
check "unsigned GET users" 401 "GET" "/api/admin/users"

exit "$FAILED"
