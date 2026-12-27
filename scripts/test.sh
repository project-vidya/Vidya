#!/usr/bin/env bash
# Every check, with a throwaway MySQL on 3311. Safe while `npm run dev` is running.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
. scripts/mysql.sh
step() { printf '\n== %s\n' "$1"; }
[ node_modules/.package-lock.json -nt package-lock.json ] || npm ci --no-audit --no-fund

step "Rust: format, lint"
(cd apps/api && cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings)

step "Web and API agree on the types"
bash scripts/types.sh --check

step "Shared: tests"
npm run -s test -w packages/shared

step "Web: lint, types, build"
npm run -s lint -w apps/web
npm run -s build -w apps/web

step "Mobile: lint, types, the settings of every school, and the Android code of two"
npm run -s lint -w apps/mobile
for dir in apps/mobile/schools/*/; do
  (cd apps/mobile && SCHOOL=$(basename "$dir") EXPO_NO_TELEMETRY=1 npx expo config --json >/dev/null)
done
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for school in demo-abc demo-xyz; do
  (cd apps/mobile && SCHOOL=$school CI=1 EXPO_NO_TELEMETRY=1 npx expo export -p android --output-dir "$tmp/$school" >/dev/null)
done

step "API on an empty MySQL"
trap 'kill ${db_pid:-} 2>/dev/null; wait 2>/dev/null || true; rm -rf "$tmp"' EXIT
start_mysql "$tmp/mysql" 3311 vidya_test
export APP_ENV=development JWT_SECRET=only-for-tests-only-for-tests-only DATA_KEY=$(openssl rand -base64 32)
# Pictures go into a folder that is thrown away. No test ever reaches S3
export FILES_DIR="$tmp/files" S3_BUCKET= S3_REGION= S3_ACCESS_KEY_ID= S3_SECRET_ACCESS_KEY= S3_ENDPOINT=
cargo run -q --manifest-path apps/api/Cargo.toml --locked -- migrate
cargo run -q --manifest-path apps/api/Cargo.toml --locked -- seed
# Made-up S3 settings, or production would already stop for the missing bucket. `seed` never calls S3
if APP_ENV=production S3_BUCKET=none S3_REGION=none S3_ACCESS_KEY_ID=none S3_SECRET_ACCESS_KEY=none \
  cargo run -q --manifest-path apps/api/Cargo.toml --locked -- seed 2>"$tmp/refused"; then
  echo "Demo data was accepted in production"; exit 1
fi
grep -q "demo data is not allowed" "$tmp/refused" || { cat "$tmp/refused"; exit 1; }
# One at a time: they block, reset and import into the same two schools
cargo test --manifest-path apps/api/Cargo.toml --locked -- --test-threads=1
printf '\nAll checks passed.\n'
