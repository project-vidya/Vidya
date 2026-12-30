#!/usr/bin/env bash
# The server inside Docker, see docker-compose.yml. Builds it, loads the demo schools and runs it, and does
# all that again when its code changes. Your code stays on your computer; what is built stays in Docker.
set -uo pipefail
cd /code/apps/api
export CARGO_TARGET_DIR=/data/target

# Made once and kept beside what was built. Without the same DATA_KEY no student could log in any more
if [ ! -s /data/keys ]; then
  (umask 077; echo "JWT_SECRET=$(openssl rand -hex 32) DATA_KEY=$(openssl rand -base64 32)" > /data/keys.new)
  mv /data/keys.new /data/keys
fi
# shellcheck disable=SC2046
export $(cat /data/keys)

# Windows does not tell Docker when a file changes, so look every 2 seconds
code() { find src migrations Cargo.toml Cargo.lock -type f -printf '%p %T@ %s\n' | sort | cksum; }
server=
stop() { [ -z "$server" ] || { kill "$server" 2>/dev/null; wait "$server"; }; server=; }
trap 'stop; exit 0' TERM INT

welcome() {
  local phone="the address stands here when you start with vidya.cmd"
  [ -z "$PHONE_ADDRESS" ] || phone="$PHONE_ADDRESS:8081, to type into the app on your phone"
  until curl -s -o /dev/null http://127.0.0.1:8900/ && curl -s -o /dev/null http://web:5173/; do sleep 1; done
  cat <<TEXT

==================================================================
  Vidya is running. Leave this window open, Ctrl+C stops it.

  School panel   http://localhost:5173/admin
                 school code ABC01, ID ADMIN1
  Super Admin    http://localhost:5173/super
                 owner@example.com, asks for an authenticator app the first time
  Password       Demo-School-1, for both

  Test app       $phone
==================================================================

TEXT
}

echo "Building the server. The first time this takes several minutes."
first=1
while true; do
  now=$(code)
  # A new migration alone is not seen by cargo
  sql=$(cat migrations/*.sql | cksum)
  [ "$sql" = "$(cat /data/sql 2>/dev/null)" ] || cargo clean -p vidya-api 2>/dev/null
  cargo build --locked &
  if wait $!; then
    echo "$sql" > /data/sql
    stop
    api=$CARGO_TARGET_DIR/debug/vidya-api
    if $api migrate && $api seed; then
      $api serve & server=$!
      if [ -n "$first" ]; then welcome & first=; else echo "The server runs with the new code."; fi
    else
      echo "The database could not be updated, see above. The server is stopped until the code changes."
    fi
  else
    echo "The code of the server has a mistake, see above. Vidya tries again when you save a change."
  fi
  while [ "$(code)" = "$now" ]; do
    [ -z "$server" ] || kill -0 "$server" 2>/dev/null || { echo "The server stopped by itself."; exit 1; }
    sleep 2 & wait $!
  done
  echo "The code of the server changed. Building it again."
done
