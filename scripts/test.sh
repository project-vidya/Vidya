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

step "Mobile: lint, types, tests, the settings of every school, and the Android code of two"
npm run -s lint -w apps/mobile
npm run -s test -w apps/mobile
for dir in apps/mobile/schools/*/; do
  (cd apps/mobile && SCHOOL=$(basename "$dir") EXPO_NO_TELEMETRY=1 npx expo config --json >/dev/null)
done
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for school in vidya demo-xyz; do
  (cd apps/mobile && SCHOOL=$school CI=1 EXPO_NO_TELEMETRY=1 npx expo export -p android --output-dir "$tmp/$school" >/dev/null)
done

step "API on an empty MySQL"
trap 'kill ${db_pid:-} 2>/dev/null; wait 2>/dev/null || true; rm -rf "$tmp"' EXIT
start_mysql "$tmp/mysql" 3311 vidya_test
export APP_ENV=development JWT_SECRET=only-for-tests-only-for-tests-only DATA_KEY=$(openssl rand -base64 32)
# Photos go into a folder that is thrown away. No test ever reaches S3
export FILES_DIR="$tmp/files" S3_BUCKET= S3_REGION= S3_ACCESS_KEY_ID= S3_SECRET_ACCESS_KEY= S3_ENDPOINT=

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
# A message and a link from before stay as they are, and the message is about nobody. One about a new
# phone goes. Whoever is blocked although no child of theirs has left was blocked by the office
my vidya_test <<'SQL'
INSERT INTO guardians (id, school_id, user_id, name) VALUES (1, 1, 2, 'Parent');
INSERT INTO student_guardians (school_id, student_id, guardian_id, relation, is_primary) VALUES (1, 1, 1, 'MOTHER', TRUE);
INSERT INTO notifications (id, school_id, kind, title, body, audience, status) VALUES
  (1, 1, 'manual', 'x', 'x', 'PEOPLE', 'SENT'), (2, 1, 'new_phone', 'x', 'x', 'PEOPLE', 'SENT');
INSERT INTO notification_deliveries (school_id, notification_id, user_id, channel) VALUES (1, 1, 2, 'IN_APP'), (1, 2, 2, 'IN_APP');
INSERT INTO users (id, school_id, name, login_id, password_hash, is_active) VALUES
  (11, 1, 'Student who left', '11', NULL, FALSE), (12, 1, 'Student who is here', '12', NULL, FALSE),
  (13, 1, 'Only child left', 'P11', 'x', FALSE), (14, 1, 'One child left, one is here', 'P11-2', 'x', FALSE),
  (15, 1, 'No child', 'P15', 'x', FALSE), (16, 1, 'Works here, child left', 'T16', 'x', FALSE),
  (17, 1, 'Works here', 'T17', 'x', FALSE), (18, 1, 'Allowed, child left', 'P18', 'x', TRUE);
INSERT INTO user_roles (school_id, user_id, role) VALUES (1, 11, 'STUDENT'), (1, 12, 'STUDENT'), (1, 13, 'PARENT'), (1, 14, 'PARENT'),
  (1, 15, 'PARENT'), (1, 16, 'PARENT'), (1, 16, 'TEACHER'), (1, 17, 'TEACHER'), (1, 18, 'PARENT');
INSERT INTO students (id, school_id, user_id, admission_no, name, status) VALUES (11, 1, 11, '11', 'x', 'ALUMNI'), (12, 1, 12, '12', 'x', 'ACTIVE');
INSERT INTO guardians (id, school_id, user_id, name) VALUES (13, 1, 13, 'x'), (14, 1, 14, 'x'), (15, 1, 15, 'x'), (16, 1, 16, 'x'), (18, 1, 18, 'x');
INSERT INTO student_guardians (school_id, student_id, guardian_id, relation, is_primary) VALUES (1, 11, 13, 'MOTHER', TRUE),
  (1, 11, 14, 'FATHER', FALSE), (1, 12, 14, 'FATHER', TRUE), (1, 11, 16, 'GUARDIAN', FALSE), (1, 11, 18, 'GUARDIAN', FALSE);
SQL
my vidya_test < apps/api/migrations/0008_parent_links.sql
got=$(my vidya_test -e "SELECT g.student_id, g.is_primary, d.user_id, n.about_student_id IS NULL
  FROM student_guardians g, notifications n LEFT JOIN notification_deliveries d ON d.notification_id = n.id WHERE g.guardian_id = 1")
[ "$got" = $'1\t1\t2\t1' ] || { echo "Migration 0008 took a link or a message, or kept one about a phone: $got"; exit 1; }
got=$(my vidya_test -e "SELECT GROUP_CONCAT(id ORDER BY id) FROM users WHERE blocked_by_hand")
[ "$got" = 12,14,15,16,17 ] || { echo "Migration 0008 is wrong about who was blocked by hand: $got"; exit 1; }
# A holiday from before stays one of the whole school, and Sunday is off in every year
my vidya_test < apps/api/migrations/0009_attendance.sql
my vidya_test <<'SQL'
INSERT INTO holidays (school_id, title, from_date, to_date) VALUES (1, 'Diwali', '2026-11-08', '2026-11-09');
INSERT INTO academic_years (school_id, name, starts_on, ends_on) VALUES (1, '2026-27', '2026-04-01', '2027-03-31');
SQL
my vidya_test < apps/api/migrations/0010_calendar.sql
got=$(my vidya_test -e "SELECT e.kind, e.title, e.from_date, e.to_date, y.days_off, (SELECT COUNT(*) FROM calendar_entry_classes)
  FROM calendar_entries e JOIN academic_years y ON y.school_id = e.school_id")
[ "$got" = $'HOLIDAY\tDiwali\t2026-11-08\t2026-11-09\t------E\t0' ] || { echo "Migration 0010 changed a holiday: $got"; exit 1; }
# An old module name becomes the names of what was in it, with the switch, its end, its reason and who set
# it. Plans 1 to 3 have all seven old names, from 0006 on. School 2 hides only the notices
my vidya_test <<'SQL'
INSERT INTO plans (id, name) VALUES (11, 'Two'), (12, 'Notices only'), (13, 'Three single');
INSERT INTO plan_features (plan_id, feature) VALUES (11, 'LEARNING'), (11, 'BUSES'), (12, 'NOTICES'),
  (13, 'LEARNING'), (13, 'EXAMS'), (13, 'ATTENDANCE');
INSERT INTO super_admins (id, email, name, password_hash) VALUES (1, 'x', 'x', 'x');
INSERT INTO school_features (school_id, feature, is_enabled, ends_on, reason, set_by, set_at) VALUES
  (1, 'LEARNING', FALSE, '2027-03-31', 'बाद में', 1, '2026-12-01 10:00:00.5'), (1, 'NOTICES', FALSE, NULL, NULL, NULL, '2026-12-02'),
  (1, 'BUSES', TRUE, '2027-01-31', 'Trial', 1, '2026-12-03'), (2, 'FEES', TRUE, NULL, NULL, NULL, '2026-12-04');
INSERT INTO users (id, school_id, name, login_id) VALUES (21, 2, 'Admin', 'A');
INSERT INTO school_hidden_features (school_id, feature, hidden_by, hidden_at) VALUES (1, 'LEARNING', 3, '2026-12-05'),
  (1, 'BUSES', 4, '2026-12-06'), (2, 'NOTICES', 21, '2026-12-07');
SQL
my vidya_test < apps/api/migrations/*_module_groups.sql
got=$(my vidya_test -e "SELECT p.id, GROUP_CONCAT(f.feature ORDER BY f.feature) FROM plans p LEFT JOIN plan_features f ON f.plan_id = p.id
  WHERE NOT p.includes_all GROUP BY p.id ORDER BY p.id")
all=FEES,LMS,TRANSPORT
[ "$got" = "$(printf "1\t$all\n2\t$all\n3\t$all\n11\tASSIGNMENTS,TIMETABLE,TRANSPORT\n12\tNULL\n13\tASSIGNMENTS,EXAMS,TIMETABLE")" ] || { echo "The migration of the module groups changed a plan: $got"; exit 1; }
got=$(my vidya_test -e "SELECT school_id, feature, is_enabled, ends_on, reason, set_by, set_at FROM school_features ORDER BY school_id, feature")
learning='0\t2027-03-31\tबाद में\t1\t2026-12-01 10:00:00.500' notices='0\tNULL\tNULL\tNULL\t2026-12-02 00:00:00.000'
[ "$got" = "$(printf "1\tASSIGNMENTS\t$learning\n1\tCALENDAR\t$notices\n1\tNOTICES\t$notices\n1\tTIMETABLE\t$learning
1\tTRANSPORT\t1\t2027-01-31\tTrial\t1\t2026-12-03 00:00:00.000\n2\tFEES\t1\tNULL\tNULL\tNULL\t2026-12-04 00:00:00.000")" ] || { echo "The migration of the module groups changed a switch: $got"; exit 1; }
got=$(my vidya_test -e "SELECT school_id, feature, hidden_by, DATE(hidden_at) FROM school_hidden_features ORDER BY school_id, feature")
[ "$got" = "$(printf '1\tASSIGNMENTS\t3\t2026-12-05\n1\tTIMETABLE\t3\t2026-12-05\n1\tTRANSPORT\t4\t2026-12-06\n2\tCALENDAR\t21\t2026-12-07\n2\tNOTICES\t21\t2026-12-07')" ] || { echo "The migration of the module groups changed what a school hides: $got"; exit 1; }
# Everybody with a staff role gets a row with the work details, a teacher with the dates from before, and nobody loses
# a role. 3 teaches, 4 and 16 are something else too, 17 taught until now, 22 is a teacher whose dates cannot be right
my vidya_test <<'SQL'
UPDATE user_roles SET role = 'ACCOUNTANT' WHERE user_id = 17;
INSERT INTO users (id, school_id, name, login_id) VALUES (22, 2, 'x', 'T22'), (23, 2, 'x', 'D23');
INSERT INTO user_roles (school_id, user_id, role) VALUES (1, 4, 'PRINCIPAL'), (2, 21, 'SCHOOL_ADMIN'), (2, 22, 'TEACHER'), (2, 23, 'DRIVER');
INSERT INTO teachers (school_id, user_id, employee_no, qualification, joined_on, left_on) VALUES (1, 3, 'T1', 'B.Ed.', '2020-04-01', NULL),
  (1, 4, 'T2', NULL, '2021-04-01', '2026-03-31'), (1, 17, 'T17', NULL, '2019-07-01', NULL), (2, 22, 'T22', NULL, '2024-04-01', '2023-04-01');
SQL
roles() { my vidya_test -e "SELECT user_id, GROUP_CONCAT(role ORDER BY CAST(role AS CHAR)) FROM user_roles GROUP BY user_id ORDER BY user_id"; }
# Who was given the right to set passwords sees with it what those logins see: a role of school 1, and one person until a day
my vidya_test <<'SQL'
INSERT INTO access_roles (id, school_id, role) VALUES (1, 1, 'ACCOUNTANT'), (2, 2, 'TEACHER');
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach) VALUES (1, 1, 'MANAGE_LOGINS', 'SCHOOL'), (2, 2, 'MANAGE_LOGINS', 'NONE');
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by) VALUES (2, 23, 'MANAGE_LOGINS', 'SCHOOL', '2027-01-31', 21);
SQL
had=$(roles)
my vidya_test < apps/api/migrations/0014_staff_attendance.sql
[ "$(roles)" = "$had" ] || { echo "Migration 0014 changed a role: $(roles)"; exit 1; }
got=$(my vidya_test -e "SELECT m.school_id, m.user_id, m.job_title, m.joined_on, m.left_on, t.qualification
  FROM staff_members m LEFT JOIN teachers t ON t.school_id = m.school_id AND t.user_id = m.user_id ORDER BY m.user_id")
none='NULL\tNULL\tNULL\tNULL'
[ "$got" = "$(printf "1\t3\tNULL\t2020-04-01\tNULL\tB.Ed.\n1\t4\tNULL\t2021-04-01\t2026-03-31\tNULL\n1\t16\t$none\n1\t17\tNULL\t2019-07-01\tNULL\tNULL
2\t21\t$none\n2\t22\tNULL\t2024-04-01\tNULL\tNULL\n2\t23\t$none")" ] || { echo "Migration 0014 is wrong about who works here: $got"; exit 1; }
my vidya_test < apps/api/migrations/0015_staff_leave.sql
for right in SEE_STAFF_ATTENDANCE SEE_STAFF_LEAVE; do
  got=$(my vidya_test -e "SELECT school_id, access_role_id, reach, NULL FROM access_role_permissions WHERE permission = '$right'
    UNION ALL SELECT school_id, user_id, reach, ends_on FROM user_permissions WHERE permission = '$right'")
  [ "$got" = $'1\t1\tSCHOOL\tNULL\n2\t23\tSCHOOL\t2027-01-31' ] || { echo "Whoever sets passwords has not got $right: $got"; exit 1; }
done
# The old codes had six signs and were only alone at their school. They stop, and `migrate` makes new ones
cat apps/api/migrations/0016_*.sql apps/api/migrations/0017_*.sql | my vidya_test
my vidya_test -e "INSERT INTO student_codes (id, school_id, student_id, code_hash, code_enc, replaced_at) VALUES
  (1, 1, 1, 'a', 'x', NULL), (2, 1, 1, 'b', NULL, '2026-12-01'), (3, 1, 2, 'c', 'x', NULL)"
my vidya_test < apps/api/migrations/0018_login_numbers.sql
got=$(my vidya_test -e "SELECT COUNT(*), SUM(replaced_at IS NULL), SUM(code_enc IS NOT NULL), SUM(replaced_at = '2026-12-01') FROM student_codes")
[ "$got" = $'3\t0\t0\t1' ] || { echo "Migration 0018 is wrong about the old codes: $got"; exit 1; }
# What a class is taught, has in its timetable or was set as an assignment becomes its subject, once. What was taken
# back does not, and a class teacher is no subject
my vidya_test < apps/api/migrations/0019_login_with_phone.sql
my vidya_test <<'SQL'
SET @year = (SELECT id FROM academic_years WHERE school_id = 1);
SET @teacher = (SELECT id FROM teachers WHERE school_id = 1 AND user_id = 3);
INSERT INTO classes (id, school_id, name, sort_order) VALUES (1, 1, '5', 5);
INSERT INTO sections (id, school_id, class_id, name) VALUES (1, 1, 1, 'A'), (2, 1, 1, 'B');
INSERT INTO subjects (id, school_id, name) VALUES (1, 1, 'Taught'), (2, 1, 'Lesson'), (3, 1, 'Work'), (4, 1, 'Taken back'), (5, 1, 'Unused');
INSERT INTO teacher_assignments (school_id, academic_year_id, teacher_id, section_id, subject_id)
  VALUES (1, @year, @teacher, 1, 1), (1, @year, @teacher, 2, 1), (1, @year, @teacher, 1, NULL);
INSERT INTO timetable_periods (id, school_id, name, starts_at, ends_at) VALUES (1, 1, '1', '08:00', '09:00');
INSERT INTO timetable_entries (school_id, academic_year_id, section_id, weekday, period_id, subject_id, teacher_id)
  VALUES (1, @year, 2, 1, 1, 2, @teacher), (1, @year, 1, 2, 1, 1, @teacher);
INSERT INTO homework (school_id, academic_year_id, section_id, subject_id, created_by, title, due_on, deleted_at)
  VALUES (1, @year, 1, 3, 3, 'x', '2026-12-01', NULL), (1, @year, 1, 4, 3, 'x', '2026-12-01', '2026-12-02');
SQL
my vidya_test < apps/api/migrations/0020_class_subjects.sql
got=$(my vidya_test -e "SELECT class_id, subject_id, optional FROM class_subjects ORDER BY class_id, subject_id")
[ "$got" = $'1\t1\t0\n1\t2\t0\n1\t3\t0' ] || { echo "Migration 0020 is wrong about the subjects of a class: $got"; exit 1; }
# Whoever has a right that now needs student leave gets it: once, also with several such rights, and then
# the latest end, or no end
my vidya_test <<'SQL'
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach) VALUES (1, 1, 'MANAGE_YEAR', 'SCHOOL'), (2, 2, 'MANAGE_YEAR', 'SCHOOL');
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by) VALUES
  (2, 22, 'CHANGE_STUDENTS', 'SCHOOL', NULL, 21), (2, 22, 'LINK_PARENTS', 'SCHOOL', '2027-03-31', 21), (2, 23, 'CHANGE_CLASSES', 'SCHOOL', '2027-02-28', 21);
SQL
my vidya_test < apps/api/migrations/0021_student_leave.sql
student_leave() {
  my vidya_test -e "SELECT school_id, access_role_id, reach, NULL FROM access_role_permissions WHERE permission = '$1'
    UNION ALL SELECT school_id, user_id, reach, ends_on FROM user_permissions WHERE permission = '$1' ORDER BY 1, 2"
}
got=$(student_leave SEE_STUDENT_LEAVE)
[ "$got" = $'1\t1\tSCHOOL\tNULL\n2\t2\tSCHOOL\tNULL\n2\t22\tSCHOOL\tNULL\n2\t23\tSCHOOL\t2027-02-28' ] || { echo "Migration 0021 is wrong about who sees student leave: $got"; exit 1; }
got=$(student_leave DECIDE_STUDENT_LEAVE)
[ "$got" = $'1\t1\tSCHOOL\tNULL\n2\t23\tSCHOOL\t2027-02-28' ] || { echo "Migration 0021 is wrong about who decides about student leave: $got"; exit 1; }
# Both ways to hand out a parent's login keep working with the right to see library records.
my vidya_test <<'SQL'
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach) VALUES (1, 1, 'LINK_PARENTS', 'SCHOOL');
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by) VALUES
  (2, 22, 'MANAGE_LOGINS', 'SCHOOL', NULL, 21), (2, 23, 'LINK_PARENTS', 'SCHOOL', '2027-03-31', 21);
SQL
my vidya_test < apps/api/migrations/0040_library.sql
got=$(student_leave SEE_LIBRARY)
[ "$got" = $'1\t1\tSCHOOL\tNULL\n2\t22\tSCHOOL\tNULL\n2\t23\tSCHOOL\t2027-03-31' ] || { echo "Migration 0040 is wrong about who sees the library: $got"; exit 1; }
my vidya_test -e "DROP DATABASE vidya_test; CREATE DATABASE vidya_test CHARACTER SET utf8mb4"

cargo run -q --manifest-path apps/api/Cargo.toml --locked -- migrate
cargo run -q --manifest-path apps/api/Cargo.toml --locked -- seed
# Without S3 settings too: only `serve` needs them
if APP_ENV=production cargo run -q --manifest-path apps/api/Cargo.toml --locked -- seed 2>"$tmp/refused"; then
  echo "Demo data was accepted in production"; exit 1
fi
grep -q "demo data is not allowed" "$tmp/refused" || { cat "$tmp/refused"; exit 1; }
# One at a time: they block, reset and import into the same two schools
# Large integration cases hold many debug-build futures on the test thread.
RUST_MIN_STACK=${RUST_MIN_STACK:-4194304} cargo test --manifest-path apps/api/Cargo.toml --locked -- --test-threads=1
printf '\nAll checks passed.\n'
