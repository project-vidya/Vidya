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

# Schools that are there before a migration keep what they have. The other tests start with an empty database
my() { MYSQL_PWD=$(cat "$tmp/mysql/password") mysql --no-defaults -uvidya -S "$tmp/mysql/s" --default-character-set=utf8mb4 -N "$@"; }
cat apps/api/migrations/000[1-5]_*.sql | my vidya_test
my vidya_test <<'SQL'
INSERT INTO schools (id, code, slug, name, board) VALUES (1, 'A', 'a', 'A', 'CBSE'), (2, 'B', 'b', 'B', 'CBSE');
INSERT INTO plans (id, name, pricing, cycle, price) VALUES (1, 'everything', 'FLAT', 'YEARLY', 1), (2, 'Old', 'FLAT', 'YEARLY', 1), (3, 'old', 'FLAT', 'YEARLY', 1);
INSERT INTO subscriptions (school_id, plan_id, price, period_start, period_end) VALUES (2, 3, 1, '2026-01-01', '2027-01-01');
SQL
my vidya_test < apps/api/migrations/0006_modules.sql
got=$(my vidya_test -e "SELECT s.id, p.name, p.includes_all, (SELECT COUNT(*) FROM plan_features f WHERE f.plan_id = p.id)
  FROM schools s JOIN subscriptions x ON x.school_id = s.id JOIN plans p ON p.id = x.plan_id ORDER BY s.id")
[ "$got" = $'1\tEverything\t1\t0\n2\told (3)\t0\t7' ] || { echo "Migration 0006 took something from a school: $got"; exit 1; }
# Students lose their password and are logged out. A parent, a teacher and one who is both keep theirs
my vidya_test <<'SQL'
INSERT INTO users (id, school_id, name, login_id, password_hash, totp_enabled, totp_secret_enc) VALUES
  (1, 1, 'Child', '1', 'x', TRUE, 'x'), (2, 1, 'Parent', 'P1', 'x', TRUE, 'x'), (3, 1, 'Teacher', 'T1', 'x', TRUE, 'x'), (4, 1, 'Both', 'T2', 'x', TRUE, 'x');
INSERT INTO user_roles (school_id, user_id, role) VALUES (1, 1, 'STUDENT'), (1, 2, 'PARENT'), (1, 3, 'TEACHER'), (1, 4, 'TEACHER'), (1, 4, 'STUDENT');
INSERT INTO refresh_tokens (school_id, user_id, family, token_hash, expires_at) SELECT 1, id, 'x', id, '2040-01-01' FROM users;
INSERT INTO password_requests (school_id, user_id) SELECT 1, id FROM users;
INSERT INTO students (id, school_id, user_id, admission_no, name, status) VALUES (1, 1, 1, '1', 'Child', 'ACTIVE'), (2, 1, NULL, '2', 'Gone', 'LEFT');
SQL
my vidya_test < apps/api/migrations/0007_student_codes.sql
got=$(my vidya_test -e "SELECT u.id, u.password_hash, u.must_change_password, u.totp_enabled, u.totp_secret_enc IS NULL, u.session_epoch,
  t.revoked_at IS NULL, p.done_at IS NULL FROM users u JOIN refresh_tokens t ON t.user_id = u.id JOIN password_requests p ON p.user_id = u.id ORDER BY u.id")
kept='x\t1\t1\t0\t0\t1\t1'
[ "$got" = "$(printf "1\tNULL\t0\t0\t1\t1\t0\t0\n2\t$kept\n3\t$kept\n4\t$kept")" ] || { echo "Migration 0007 is wrong about passwords: $got"; exit 1; }
my vidya_test -e "DROP DATABASE vidya_test; CREATE DATABASE vidya_test CHARACTER SET utf8mb4"

cargo run -q --manifest-path apps/api/Cargo.toml --locked -- migrate
cargo run -q --manifest-path apps/api/Cargo.toml --locked -- seed
if APP_ENV=production cargo run -q --manifest-path apps/api/Cargo.toml --locked -- seed 2>/dev/null; then
  echo "Demo data was accepted in production"; exit 1
fi
# One at a time: they block, reset and import into the same two schools
cargo test --manifest-path apps/api/Cargo.toml --locked -- --test-threads=1
printf '\nAll checks passed.\n'
