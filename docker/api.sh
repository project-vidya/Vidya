#!/usr/bin/env bash
# The server inside Docker, see docker-compose.yml. Gets or builds it, loads the demo schools and runs it, and
# does all that again when its code changes. Your code stays on your computer; what is built stays in Docker.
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
code() { find . -path ./target -prune -o -path ./tests -prune -o -type f -printf '%p %T@ %s\n' | sort | cksum; }
server=
stop() { [ -z "$server" ] || { kill "$server" 2>/dev/null; wait "$server"; }; server=; }
trap 'stop; exit 0' TERM INT

welcome() {
  until curl -s -o /dev/null http://127.0.0.1:8900/ && curl -s -o /dev/null http://web:5173/; do sleep 1; done
  cat <<TEXT

==================================================================
  Vidya is running. Leave this window open, Ctrl+C stops it.

  School panel   http://localhost:5173/admin
                 school code ABC01, ID ADMIN1
  Super Admin    http://localhost:5173/super
                 owner@example.com, asks for an authenticator app the first time
  Password       Demo-School-1, for both

  Address for the phone:  ${PHONE_ADDRESS:-shown only when you start with vidya.cmd}
==================================================================

TEXT
}

# Without the notes for a debugger rustc needs a fifth less memory and time
export CARGO_PROFILE_DEV_DEBUG=0
api=/data/vidya-api
READY=https://github.com/project-vidya/Vidya/releases/download/dev-server

# Puts the server for this code in place. GitHub makes one after each merge, so only changed code is built here
make() {
  local name
  name=$(bash /code/docker/server-name.sh)
  [ "$(cat /data/name 2>/dev/null)" = "$name" ] && [ -x $api ] && return
  rm -f /data/name
  if curl -fsL --retry 2 --connect-timeout 10 -o /data/new.gz "$READY/$name.gz" && gunzip -f /data/new.gz; then
    echo "Got the ready server from GitHub."
    chmod +x /data/new && mv /data/new $api
  else
    echo "GitHub has no ready server for this code, so it is built here."
    echo "That needs about 2.5 GB of free memory, and the first time it can take half an hour."
    echo "Just merged? GitHub needs about 10 minutes. Then stop this with Ctrl+C and start it again."
    # A new migration alone is not seen by cargo
    cargo clean -p vidya-api 2>/dev/null
    cargo build --locked &
    wait $! || return
    cp $CARGO_TARGET_DIR/debug/vidya-api /data/new && mv /data/new $api
  fi
  echo "$name" > /data/name
}

first=1
while true; do
  now=$(code)
  if make; then
    stop
    if $api migrate 2>&1 | tee /data/said && $api seed; then
      $api serve & server=$!
      if [ -n "$first" ]; then welcome & first=; else echo "The server runs with the new code."; fi
    elif grep -q "DATA_KEY is not the key" /data/said; then
      cat <<TEXT

==================================================================
  Vidya cannot start: Docker still has a database of an earlier
  try, and it does not fit to this one.

  To start over with the demo schools: press Ctrl+C, then write
      .\\vidya fresh
  This deletes what was entered in Vidya on this computer.
==================================================================

TEXT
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
  echo "The code of the server changed."
done
