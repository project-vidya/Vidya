#!/usr/bin/env bash
# Writes the TypeScript types of the API from the Rust code. --check only compares.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
cargo run -q --manifest-path apps/api/Cargo.toml --locked -- openapi > "$tmp/openapi.json"
npx openapi-typescript "$tmp/openapi.json" -o "$tmp/api.d.ts" >/dev/null
if [ "${1:-}" = --check ]; then
  cmp -s "$tmp/api.d.ts" packages/shared/src/api.d.ts || { echo "The API changed. Run: npm run types"; exit 1; }
else
  cp "$tmp/api.d.ts" packages/shared/src/api.d.ts
fi
