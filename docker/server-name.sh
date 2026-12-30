#!/usr/bin/env bash
# The name of the server for exactly this code. The same on GitHub, which makes it, and in Docker, which looks for it.
set -euo pipefail
cd "$(dirname "$0")/../apps/api"
echo "vidya-api-$(find . -path ./target -prune -o -path ./tests -prune -o -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16)"
