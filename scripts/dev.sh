#!/usr/bin/env bash
# Runs everything on this computer: MySQL on 3310, API on 8900, web panel on 5173. Ctrl+C stops all.
# --fresh deletes the local data first and loads the demo schools again.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
. scripts/mysql.sh

for p in 8900 5173; do
  if ss -ltnH | grep -q ":$p "; then echo "Port $p is in use. Is it already running?"; exit 1; fi
done
if [ "${1:-}" = --fresh ]; then rm -rf .data/mysql .data/files; fi
if [ ! -f .env ]; then
  # shellcheck disable=SC2016
  (umask 077; sed -e "s|^JWT_SECRET=.*|JWT_SECRET=$(openssl rand -hex 32)|" \
    -e "s|^DATA_KEY=.*|DATA_KEY=$(openssl rand -base64 32)|" .env.example > .env)
fi
set -a; . ./.env; set +a
[ node_modules/.package-lock.json -nt package-lock.json ] || npm ci --no-audit --no-fund
cargo build --manifest-path apps/api/Cargo.toml --locked

pids=()
trap 'kill "${pids[@]}" 2>/dev/null; wait 2>/dev/null || true' EXIT
trap 'exit 130' INT TERM HUP
if [ "${USE_DATABASE_URL:-}" != 1 ]; then # set to 1 in .env to use Docker or another MySQL
  start_mysql "$PWD/.data/mysql" 3310 vidya; pids+=("$db_pid")
fi
api=apps/api/target/debug/vidya-api
$api migrate
$api seed
$api serve & pids+=($!)
(cd apps/web && exec ../../node_modules/.bin/vite --strictPort) & pids+=($!) # not through npm, which leaves vite running
wait -n "${pids[@]}"
