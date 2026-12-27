-- ProjectVidya: the full MySQL 8 schema.
--
-- Rules used everywhere
--  * A table holding school data has PRIMARY KEY (school_id, id): a row cannot be looked up by
--    primary key without saying which school, and each school's rows sit together on disk.
--  * A link between two school tables always uses (school_id, other_id), so MySQL itself refuses
--    to join a School A student to a School B class.
--  * No cascading deletes: MySQL refuses to delete a row that other rows need.
--  * Money is DECIMAL(12,2). Times are UTC (every connection sets time_zone '+00:00').
--    A DATE is a calendar day in Asia/Kolkata.
--  * Columns ending _enc are encrypted by the server, columns ending _hash are hashed.

SET NAMES utf8mb4;

-- ───────────────────────── Platform (owner only) ─────────────────────────

CREATE TABLE schools (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(20) CHARACTER SET ascii NOT NULL,              -- ABC01, sent by the app before login
  slug VARCHAR(40) CHARACTER SET ascii NOT NULL,              -- demo-abc, the folder of its app
  name VARCHAR(150) NOT NULL,
  name_hi VARCHAR(150),
  board ENUM('HBSE','CBSE','OTHER') NOT NULL,
  udise_code VARCHAR(20),
  address VARCHAR(300),
  district VARCHAR(60),
  status ENUM('ACTIVE','CLOSED') NOT NULL DEFAULT 'ACTIVE',   -- suspension lives in subscriptions
  credit_balance INT NOT NULL DEFAULT 0,                      -- always the sum of message_credits
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_schools_code (code),
  UNIQUE KEY uq_schools_slug (slug),
  CHECK (credit_balance >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE super_admins (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(190) NOT NULL UNIQUE,
  name VARCHAR(100) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  totp_secret_enc VARBINARY(255),
  totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,                -- login is refused until this is set up
  totp_last_step BIGINT UNSIGNED,
  session_epoch INT UNSIGNED NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE super_refresh_tokens (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  super_admin_id BIGINT UNSIGNED NOT NULL,
  family CHAR(36) CHARACTER SET ascii NOT NULL,
  token_hash CHAR(64) CHARACTER SET ascii NOT NULL UNIQUE,
  expires_at DATETIME(3) NOT NULL,
  used_at DATETIME(3),
  revoked_at DATETIME(3),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_super_refresh_family (family),
  FOREIGN KEY (super_admin_id) REFERENCES super_admins (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE super_audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  super_admin_id BIGINT UNSIGNED,
  about_school_id BIGINT UNSIGNED,
  action VARCHAR(60) NOT NULL,
  entity VARCHAR(60) NOT NULL,
  entity_id BIGINT UNSIGNED,
  before_data JSON,
  after_data JSON,
  ip VARCHAR(45),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_super_audit_school (about_school_id, id),
  FOREIGN KEY (super_admin_id) REFERENCES super_admins (id),
  FOREIGN KEY (about_school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE plans (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  pricing ENUM('PER_STUDENT','FLAT') NOT NULL,
  cycle ENUM('MONTHLY','YEARLY') NOT NULL,
  price DECIMAL(12,2) NOT NULL,
  max_students INT UNSIGNED,                                  -- NULL = no limit
  included_credits INT UNSIGNED NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CHECK (price >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- What a school pays the platform. Kept apart from student fees in every way.
CREATE TABLE subscriptions (
  school_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,             -- one per school, history is the invoices
  plan_id BIGINT UNSIGNED NOT NULL,
  status ENUM('TRIAL','ACTIVE','GRACE','SUSPENDED','CANCELLED') NOT NULL DEFAULT 'TRIAL',
  price DECIMAL(12,2) NOT NULL,                               -- agreed price, a plan change does not alter it
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  grace_until DATE,
  autopay_token VARCHAR(80) CHARACTER SET ascii,              -- set when the school pays by autopay
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_subscriptions_due (status, period_end),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  FOREIGN KEY (plan_id) REFERENCES plans (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE subscription_invoices (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  invoice_no VARCHAR(30) CHARACTER SET ascii NOT NULL,
  kind ENUM('SUBSCRIPTION','CREDITS') NOT NULL,
  period_start DATE,
  period_end DATE,
  student_count INT UNSIGNED,
  credits INT UNSIGNED,
  amount DECIMAL(12,2) NOT NULL,
  tax_percent DECIMAL(5,2) NOT NULL DEFAULT 0,                -- set by the owner, see LEGAL_TO_CONFIRM.md
  tax_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
  total DECIMAL(12,2) NOT NULL,
  status ENUM('DUE','PAID','VOID') NOT NULL DEFAULT 'DUE',
  due_on DATE NOT NULL,
  paid_at DATETIME(3),
  paid_by_mode VARCHAR(20),
  gateway_order_id VARCHAR(80) UNIQUE,
  gateway_payment_id VARCHAR(80) UNIQUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_sub_invoices_id (id),
  UNIQUE KEY uq_sub_invoices_no (invoice_no),
  KEY ix_sub_invoices_due (status, due_on),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  CHECK (total = amount + tax_amount)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE platform_webhook_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_id VARCHAR(100) CHARACTER SET ascii NOT NULL UNIQUE,  -- the same event twice does nothing
  kind VARCHAR(60) NOT NULL,
  payload JSON NOT NULL,
  processed_at DATETIME(3),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Work done in the background: messages, PDFs, reminders. Written in the same transaction as the
-- payment or attendance that caused it, so a job is never lost and never runs for a rollback.
CREATE TABLE jobs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  school_id BIGINT UNSIGNED,                                  -- NULL = platform job
  kind VARCHAR(60) CHARACTER SET ascii NOT NULL,
  payload JSON NOT NULL,
  dedupe_key VARCHAR(150) CHARACTER SET ascii UNIQUE,         -- absence:12:9081 is queued once, ever
  status ENUM('QUEUED','RUNNING','DONE','FAILED') NOT NULL DEFAULT 'QUEUED',
  run_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  locked_until DATETIME(3),
  last_error VARCHAR(500),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_jobs_next (status, run_at),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ───────────────────────── School setup ─────────────────────────

CREATE TABLE school_branding (
  school_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  app_name VARCHAR(50) NOT NULL,
  logo_key VARCHAR(255),                                      -- public: shown before login
  primary_color CHAR(7) CHARACTER SET ascii NOT NULL DEFAULT '#CC4A00',
  secondary_color CHAR(7) CHARACTER SET ascii NOT NULL DEFAULT '#000000',
  phone VARCHAR(15),
  email VARCHAR(190),
  website VARCHAR(190),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  CHECK (REGEXP_LIKE(primary_color, '^#[0-9A-Fa-f]{6}$')),
  CHECK (REGEXP_LIKE(secondary_color, '^#[0-9A-Fa-f]{6}$'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE school_features (
  school_id BIGINT UNSIGNED NOT NULL,
  feature VARCHAR(40) CHARACTER SET ascii NOT NULL,           -- fees, homework, complaints ...
  is_enabled BOOLEAN NOT NULL,
  PRIMARY KEY (school_id, feature),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Quiet hours, absence alert delay, fee cap, financial year start, two-step rule ...
CREATE TABLE school_settings (
  school_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(60) CHARACTER SET ascii NOT NULL,
  value JSON NOT NULL,
  PRIMARY KEY (school_id, name),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE app_builds (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  platform ENUM('ANDROID','IOS') NOT NULL,
  package_id VARCHAR(120) CHARACTER SET ascii NOT NULL,
  version_name VARCHAR(20) CHARACTER SET ascii NOT NULL,
  version_code INT UNSIGNED NOT NULL,
  status ENUM('BUILT','SUBMITTED','LIVE','REJECTED') NOT NULL DEFAULT 'BUILT',
  store_account VARCHAR(120),                                 -- whose Play Console or Apple account
  note VARCHAR(300),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_app_builds_id (id),
  UNIQUE KEY uq_app_builds_version (platform, package_id, version_code),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ───────────────────────── People and login ─────────────────────────

CREATE TABLE users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(100) NOT NULL,
  login_id VARCHAR(40) CHARACTER SET ascii NOT NULL,          -- student 1001, parent P1001, staff T12
  password_hash VARCHAR(255) NOT NULL,
  must_change_password BOOLEAN NOT NULL DEFAULT TRUE,         -- true after a first or reset password
  session_epoch INT UNSIGNED NOT NULL DEFAULT 0,              -- goes up to log out every device at once
  phone VARCHAR(15) CHARACTER SET ascii,
  email VARCHAR(190),
  totp_secret_enc VARBINARY(255),
  totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  totp_last_step BIGINT UNSIGNED,                             -- a used code cannot be used again
  language ENUM('hi','en') NOT NULL DEFAULT 'hi',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at DATETIME(3),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_users_id (id),
  UNIQUE KEY uq_users_login (school_id, login_id),
  KEY ix_users_phone (school_id, phone),
  KEY ix_users_name (school_id, name),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A teacher whose child studies in the same school has two rows here and one login.
CREATE TABLE user_roles (
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  role ENUM('SCHOOL_ADMIN','PRINCIPAL','ACCOUNTANT','TEACHER','DRIVER','PARENT','STUDENT') NOT NULL,
  PRIMARY KEY (school_id, user_id, role),
  KEY ix_user_roles_role (school_id, role),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE refresh_tokens (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  family CHAR(36) CHARACTER SET ascii NOT NULL,               -- one login; reusing an old token kills it
  token_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  device VARCHAR(120),
  expires_at DATETIME(3) NOT NULL,
  used_at DATETIME(3),
  revoked_at DATETIME(3),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_refresh_id (id),
  UNIQUE KEY uq_refresh_hash (token_hash),
  KEY ix_refresh_family (school_id, family),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Wrong tries, to slow down guessing. Counted per ID and per address, never per ID alone: IDs are
-- easy to guess, and one child must not be able to lock another child out.
CREATE TABLE login_attempts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  school_id BIGINT UNSIGNED,                                  -- NULL = Super Admin login
  login_id VARCHAR(190) NOT NULL,
  ip VARCHAR(45) CHARACTER SET ascii NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_attempts_who (school_id, login_id, created_at),
  KEY ix_attempts_ip (ip, created_at),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- "Forgot password" from the app. The office sees the list and hands out a new first password.
CREATE TABLE password_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  done_at DATETIME(3),
  done_by BIGINT UNSIGNED,
  only_open TINYINT GENERATED ALWAYS AS (IF(done_at IS NULL, 1, NULL)) STORED,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_password_requests_id (id),
  UNIQUE KEY uq_password_requests_open (school_id, user_id, only_open), -- asking ten times is one row
  KEY ix_password_requests_open (school_id, only_open, id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, done_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE device_tokens (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  token VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  platform ENUM('ANDROID','IOS') NOT NULL,
  last_seen_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_device_id (id),
  UNIQUE KEY uq_device_token (token),                         -- a phone gets messages for one login only
  KEY ix_device_user (school_id, user_id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE files (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  storage_key VARCHAR(255) CHARACTER SET ascii NOT NULL,      -- always starts schools/<school_id>/
  original_name VARCHAR(200) NOT NULL,
  mime VARCHAR(100) CHARACTER SET ascii NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  purpose VARCHAR(40) CHARACTER SET ascii NOT NULL,           -- decides who may download it
  uploaded_by BIGINT UNSIGNED,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_files_id (id),
  UNIQUE KEY uq_files_key (storage_key),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  FOREIGN KEY (school_id, uploaded_by) REFERENCES users (school_id, id),
  CHECK (storage_key LIKE CONCAT('schools/', school_id, '/%'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED,
  action VARCHAR(60) NOT NULL,
  entity VARCHAR(60) NOT NULL,
  entity_id BIGINT UNSIGNED,
  before_data JSON,                                           -- never passwords, tokens or full IDs
  after_data JSON,
  reason VARCHAR(300),
  ip VARCHAR(45),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_audit_id (id),
  KEY ix_audit_entity (school_id, entity, entity_id),
  KEY ix_audit_user (school_id, user_id, id),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ───────────────────────── Academics ─────────────────────────

CREATE TABLE academic_years (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(20) NOT NULL,                                  -- 2026-27
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  only_current TINYINT GENERATED ALWAYS AS (IF(is_current, 1, NULL)) STORED,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_years_id (id),
  UNIQUE KEY uq_years_name (school_id, name),
  UNIQUE KEY uq_years_current (school_id, only_current),      -- a school has one current year
  FOREIGN KEY (school_id) REFERENCES schools (id),
  CHECK (ends_on > starts_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE classes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(40) NOT NULL,
  sort_order SMALLINT NOT NULL,                               -- also decides the next class at promotion
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_classes_id (id),
  UNIQUE KEY uq_classes_name (school_id, name),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE sections (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  class_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(20) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_sections_id (id),
  UNIQUE KEY uq_sections_name (school_id, class_id, name),
  UNIQUE KEY uq_sections_class (school_id, class_id, id),     -- lets others prove section belongs to class
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE subjects (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(80) NOT NULL,
  name_hi VARCHAR(80),
  code VARCHAR(20),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_subjects_id (id),
  UNIQUE KEY uq_subjects_name (school_id, name),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE students (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED,                                    -- set when the student may log in
  admission_no VARCHAR(30) CHARACTER SET ascii NOT NULL,      -- the student ID, also the login
  name VARCHAR(100) NOT NULL,                                 -- name in school records
  name_hi VARCHAR(100),
  name_on_aadhaar VARCHAR(100),                               -- the Aadhaar number itself is never stored
  date_of_birth DATE,
  gender ENUM('FEMALE','MALE','OTHER'),
  blood_group VARCHAR(5),
  address VARCHAR(300),
  photo_file_id BIGINT UNSIGNED,
  srn VARCHAR(30),
  ppp_family_id VARCHAR(20),
  temp_ppp_id VARCHAR(20),
  pen VARCHAR(20),
  apaar_id VARCHAR(20),
  apaar_status ENUM('NOT_STARTED','CONSENT_PENDING','REQUESTED','GENERATED','REFUSED') NOT NULL DEFAULT 'NOT_STARTED',
  status ENUM('ACTIVE','LEFT','ALUMNI') NOT NULL DEFAULT 'ACTIVE',
  admitted_on DATE,
  left_on DATE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_students_id (id),
  UNIQUE KEY uq_students_admission (school_id, admission_no),
  UNIQUE KEY uq_students_user (school_id, user_id),
  UNIQUE KEY uq_students_srn (school_id, srn),
  KEY ix_students_name (school_id, status, name),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, photo_file_id) REFERENCES files (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- One row per student per year. Promotion adds a row and never changes the old one.
CREATE TABLE student_enrollments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  class_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED NOT NULL,
  roll_no SMALLINT UNSIGNED,
  outcome ENUM('STUDYING','PROMOTED','REPEATED','LEFT','PASSED_OUT') NOT NULL DEFAULT 'STUDYING',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_enroll_id (id),
  UNIQUE KEY uq_enroll_year (school_id, academic_year_id, student_id),
  UNIQUE KEY uq_enroll_roll (school_id, academic_year_id, section_id, roll_no),
  UNIQUE KEY uq_enroll_student (school_id, student_id, id),   -- lets others prove both belong together
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, class_id, section_id) REFERENCES sections (school_id, class_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE guardians (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED,
  name VARCHAR(100) NOT NULL,
  phone VARCHAR(15) CHARACTER SET ascii,
  email VARCHAR(190),
  photo_file_id BIGINT UNSIGNED,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_guardians_id (id),
  KEY ix_guardians_phone (school_id, phone),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, photo_file_id) REFERENCES files (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE student_guardians (
  school_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  guardian_id BIGINT UNSIGNED NOT NULL,
  relation ENUM('MOTHER','FATHER','GUARDIAN') NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,                  -- first contact
  only_primary TINYINT GENERATED ALWAYS AS (IF(is_primary, 1, NULL)) STORED,
  PRIMARY KEY (school_id, student_id, guardian_id),
  UNIQUE KEY uq_guardian_primary (school_id, student_id, only_primary),
  KEY ix_student_guardians_guardian (school_id, guardian_id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, guardian_id) REFERENCES guardians (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE teachers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,                           -- name and phone are in users
  employee_no VARCHAR(30) NOT NULL,
  qualification VARCHAR(150),
  joined_on DATE,
  left_on DATE,
  photo_file_id BIGINT UNSIGNED,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_teachers_id (id),
  UNIQUE KEY uq_teachers_employee (school_id, employee_no),
  UNIQUE KEY uq_teachers_user (school_id, user_id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, photo_file_id) REFERENCES files (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- What a teacher may see. subject_id NULL = class teacher of that section.
CREATE TABLE teacher_assignments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  teacher_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED NOT NULL,
  subject_id BIGINT UNSIGNED,
  only_class_teacher TINYINT GENERATED ALWAYS AS (IF(subject_id IS NULL, 1, NULL)) VIRTUAL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_assign_id (id),
  UNIQUE KEY uq_assign_subject (school_id, academic_year_id, section_id, subject_id, teacher_id),
  UNIQUE KEY uq_assign_class_teacher (school_id, academic_year_id, section_id, only_class_teacher),
  KEY ix_assign_teacher (school_id, teacher_id, academic_year_id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, teacher_id) REFERENCES teachers (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ───────────────────────── Attendance, leave, timetable ─────────────────────────

-- One row per register a phone has sent. The same client_id again changes nothing, so a late
-- retry from an offline phone cannot undo a correction made in between.
CREATE TABLE attendance_syncs (
  school_id BIGINT UNSIGNED NOT NULL,
  client_id CHAR(36) CHARACTER SET ascii NOT NULL,
  section_id BIGINT UNSIGNED NOT NULL,
  on_date DATE NOT NULL,
  marked_by BIGINT UNSIGNED NOT NULL,
  marked_at DATETIME(3) NOT NULL,                             -- time on the phone
  received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, client_id),
  KEY ix_syncs_section (school_id, section_id, on_date),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, marked_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE attendance (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  enrollment_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED NOT NULL,                        -- section on that day
  on_date DATE NOT NULL,
  status ENUM('PRESENT','ABSENT','LATE','HALF_DAY','LEAVE') NOT NULL,
  marked_by BIGINT UNSIGNED NOT NULL,
  alerted_at DATETIME(3),                                     -- parents told once; corrections are in audit_logs
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_attendance_id (id),
  UNIQUE KEY uq_attendance_day (school_id, enrollment_id, on_date),
  KEY ix_attendance_section (school_id, section_id, on_date),
  KEY ix_attendance_date (school_id, on_date, status),
  FOREIGN KEY (school_id, enrollment_id) REFERENCES student_enrollments (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, marked_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE leave_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  reason VARCHAR(500) NOT NULL,
  file_id BIGINT UNSIGNED,
  status ENUM('PENDING','APPROVED','REJECTED','CANCELLED') NOT NULL DEFAULT 'PENDING',
  requested_by BIGINT UNSIGNED NOT NULL,
  decided_by BIGINT UNSIGNED,
  decided_at DATETIME(3),
  decision_note VARCHAR(300),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_leave_id (id),
  KEY ix_leave_student (school_id, student_id, from_date),
  KEY ix_leave_status (school_id, status, from_date),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, file_id) REFERENCES files (school_id, id),
  FOREIGN KEY (school_id, requested_by) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, decided_by) REFERENCES users (school_id, id),
  CHECK (to_date >= from_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE timetable_periods (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(30) NOT NULL,
  starts_at TIME NOT NULL,
  ends_at TIME NOT NULL,
  is_break BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_periods_id (id),
  UNIQUE KEY uq_periods_start (school_id, starts_at),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  CHECK (ends_at > starts_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE timetable_entries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED NOT NULL,
  weekday TINYINT UNSIGNED NOT NULL,                          -- 1 Monday to 7 Sunday
  period_id BIGINT UNSIGNED NOT NULL,
  subject_id BIGINT UNSIGNED NOT NULL,
  teacher_id BIGINT UNSIGNED NOT NULL,
  room VARCHAR(20),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_timetable_id (id),
  UNIQUE KEY uq_timetable_section (school_id, academic_year_id, section_id, weekday, period_id),
  UNIQUE KEY uq_timetable_teacher (school_id, academic_year_id, teacher_id, weekday, period_id), -- no clash
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, period_id) REFERENCES timetable_periods (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  FOREIGN KEY (school_id, teacher_id) REFERENCES teachers (school_id, id),
  CHECK (weekday BETWEEN 1 AND 7)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE holidays (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  title VARCHAR(150) NOT NULL,
  title_hi VARCHAR(150),
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  is_emergency BOOLEAN NOT NULL DEFAULT FALSE,
  allow_attendance BOOLEAN NOT NULL DEFAULT FALSE,
  created_by BIGINT UNSIGNED,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_holidays_id (id),
  KEY ix_holidays_dates (school_id, from_date, to_date),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id),
  CHECK (to_date >= from_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ───────────────────────── Student fees (parent pays the school) ─────────────────────────

CREATE TABLE fee_heads (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(80) NOT NULL,
  name_hi VARCHAR(80),
  is_optional BOOLEAN NOT NULL DEFAULT FALSE,                 -- transport: only for students who take it
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_fee_heads_id (id),
  UNIQUE KEY uq_fee_heads_name (school_id, name),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE fee_structures (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  class_id BIGINT UNSIGNED NOT NULL,
  fee_head_id BIGINT UNSIGNED NOT NULL,
  cycle ENUM('MONTHLY','QUARTERLY','HALF_YEARLY','YEARLY','ONE_TIME') NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  due_day TINYINT UNSIGNED NOT NULL DEFAULT 10,
  fine_type ENUM('NONE','FLAT','PER_DAY') NOT NULL DEFAULT 'NONE',
  fine_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
  fine_cap DECIMAL(12,2),
  grace_days TINYINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_fee_structures_id (id),
  UNIQUE KEY uq_fee_structures (school_id, academic_year_id, class_id, fee_head_id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, fee_head_id) REFERENCES fee_heads (school_id, id),
  CHECK (amount >= 0 AND fine_amount >= 0),
  CHECK (due_day BETWEEN 1 AND 28)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Which students take an optional fee, and at what price (transport by distance).
CREATE TABLE student_optional_fees (
  school_id BIGINT UNSIGNED NOT NULL,
  enrollment_id BIGINT UNSIGNED NOT NULL,
  fee_structure_id BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(12,2),                                       -- NULL = the normal amount
  from_date DATE NOT NULL,
  to_date DATE,
  PRIMARY KEY (school_id, enrollment_id, fee_structure_id),
  FOREIGN KEY (school_id, enrollment_id) REFERENCES student_enrollments (school_id, id),
  FOREIGN KEY (school_id, fee_structure_id) REFERENCES fee_structures (school_id, id),
  CHECK (amount IS NULL OR amount >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE concessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  enrollment_id BIGINT UNSIGNED NOT NULL,
  fee_head_id BIGINT UNSIGNED,                                -- NULL = every fee head
  type ENUM('PERCENT','FLAT') NOT NULL,
  value DECIMAL(12,2) NOT NULL,
  reason VARCHAR(200) NOT NULL,
  from_date DATE NOT NULL,
  to_date DATE,
  approved_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_concessions_id (id),
  KEY ix_concessions_enrollment (school_id, enrollment_id),
  FOREIGN KEY (school_id, enrollment_id) REFERENCES student_enrollments (school_id, id),
  FOREIGN KEY (school_id, fee_head_id) REFERENCES fee_heads (school_id, id),
  FOREIGN KEY (school_id, approved_by) REFERENCES users (school_id, id),
  CHECK (value > 0 AND (type = 'FLAT' OR value <= 100))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- What one student owes for one fee and one period.
CREATE TABLE student_fees (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  enrollment_id BIGINT UNSIGNED NOT NULL,
  fee_structure_id BIGINT UNSIGNED NOT NULL,
  period_start DATE NOT NULL,
  due_on DATE NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  concession DECIMAL(12,2) NOT NULL DEFAULT 0,
  fine DECIMAL(12,2) NOT NULL DEFAULT 0,
  paid DECIMAL(12,2) NOT NULL DEFAULT 0,                      -- always the sum of payment_allocations
  balance DECIMAL(12,2) GENERATED ALWAYS AS (amount - concession + fine - paid) STORED,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_student_fees_id (id),
  UNIQUE KEY uq_student_fees_period (school_id, enrollment_id, fee_structure_id, period_start), -- billed once
  KEY ix_student_fees_student (school_id, student_id, due_on),
  KEY ix_student_fees_due (school_id, due_on, balance),       -- reminders and defaulter list
  FOREIGN KEY (school_id, student_id, enrollment_id) REFERENCES student_enrollments (school_id, student_id, id),
  FOREIGN KEY (school_id, fee_structure_id) REFERENCES fee_structures (school_id, id),
  CHECK (amount >= 0 AND fine >= 0 AND paid >= 0 AND concession BETWEEN 0 AND amount),
  CHECK (paid <= amount - concession + fine)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE school_payment_accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  provider ENUM('RAZORPAY','MOCK') NOT NULL,
  key_id VARCHAR(100) CHARACTER SET ascii NOT NULL,
  key_secret_enc VARBINARY(512) NOT NULL,
  webhook_secret_enc VARBINARY(512) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  only_active TINYINT GENERATED ALWAYS AS (IF(is_active, 1, NULL)) STORED,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_pay_accounts_id (id),
  UNIQUE KEY uq_pay_accounts_active (school_id, only_active),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Money that really arrived or went back. Rows are only ever added.
CREATE TABLE payments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  kind ENUM('PAYMENT','REVERSAL','REFUND') NOT NULL DEFAULT 'PAYMENT',
  original_payment_id BIGINT UNSIGNED,                        -- what a reversal or refund undoes
  amount DECIMAL(12,2) NOT NULL,                              -- negative for reversal and refund
  mode ENUM('CASH','CHEQUE','UPI','BANK','ONLINE') NOT NULL,
  paid_on DATE NOT NULL,
  reference VARCHAR(100),                                     -- cheque no. or UTR
  note VARCHAR(300),
  received_by BIGINT UNSIGNED,                                -- NULL = online
  idempotency_key VARCHAR(100) CHARACTER SET ascii NOT NULL,  -- a double tap records one payment
  only_reversal BIGINT UNSIGNED GENERATED ALWAYS AS (IF(kind = 'REVERSAL', original_payment_id, NULL)) STORED,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_payments_id (id),
  UNIQUE KEY uq_payments_idempotency (school_id, idempotency_key),
  UNIQUE KEY uq_payments_reversal (school_id, only_reversal), -- reversed at most once
  KEY ix_payments_student (school_id, student_id, paid_on),
  KEY ix_payments_day (school_id, paid_on, mode),             -- daily collection report
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, original_payment_id) REFERENCES payments (school_id, id),
  FOREIGN KEY (school_id, received_by) REFERENCES users (school_id, id),
  CHECK ((kind = 'PAYMENT' AND amount > 0 AND original_payment_id IS NULL)
      OR (kind <> 'PAYMENT' AND amount < 0 AND original_payment_id IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE payment_allocations (
  school_id BIGINT UNSIGNED NOT NULL,
  payment_id BIGINT UNSIGNED NOT NULL,
  student_fee_id BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(12,2) NOT NULL,                              -- negative for reversal and refund
  PRIMARY KEY (school_id, payment_id, student_fee_id),
  FOREIGN KEY (school_id, payment_id) REFERENCES payments (school_id, id),
  FOREIGN KEY (school_id, student_fee_id) REFERENCES student_fees (school_id, id),
  CHECK (amount <> 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A parent's standing permission to collect the monthly fee. Approved by the parent in their UPI app.
CREATE TABLE fee_mandates (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  account_id BIGINT UNSIGNED NOT NULL,
  approved_by BIGINT UNSIGNED NOT NULL,
  gateway_customer_id VARCHAR(80) CHARACTER SET ascii,
  gateway_token_id VARCHAR(80) CHARACTER SET ascii,
  max_amount DECIMAL(12,2) NOT NULL,
  debit_day TINYINT UNSIGNED NOT NULL,
  status ENUM('PENDING','ACTIVE','PAUSED','CANCELLED','FAILED') NOT NULL DEFAULT 'PENDING',
  only_live TINYINT GENERATED ALWAYS AS (IF(status IN ('PENDING','ACTIVE','PAUSED'), 1, NULL)) STORED,
  expires_on DATE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_mandates_id (id),
  UNIQUE KEY uq_mandates_live (school_id, student_id, only_live), -- never two autopays for one child
  UNIQUE KEY uq_mandates_token (school_id, gateway_token_id),
  KEY ix_mandates_day (status, debit_day),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, account_id) REFERENCES school_payment_accounts (school_id, id),
  FOREIGN KEY (school_id, approved_by) REFERENCES users (school_id, id),
  CHECK (max_amount > 0 AND debit_day BETWEEN 1 AND 28)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- What the gateway sent to the school's bank account, to match against payments.
CREATE TABLE settlements (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  account_id BIGINT UNSIGNED NOT NULL,
  gateway_settlement_id VARCHAR(80) CHARACTER SET ascii NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  fees DECIMAL(12,2) NOT NULL DEFAULT 0,
  tax DECIMAL(12,2) NOT NULL DEFAULT 0,
  utr VARCHAR(60) CHARACTER SET ascii,
  settled_on DATE NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_settlements_id (id),
  UNIQUE KEY uq_settlements_gateway (school_id, gateway_settlement_id),
  KEY ix_settlements_day (school_id, settled_on),
  FOREIGN KEY (school_id, account_id) REFERENCES school_payment_accounts (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- An online attempt. It becomes a row in payments only after the signature is verified.
CREATE TABLE payment_orders (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  account_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  status ENUM('CREATED','PAID','FAILED','EXPIRED') NOT NULL DEFAULT 'CREATED',
  gateway_order_id VARCHAR(80) CHARACTER SET ascii,
  gateway_payment_id VARCHAR(80) CHARACTER SET ascii,
  payment_id BIGINT UNSIGNED,
  mandate_id BIGINT UNSIGNED,                                 -- set when collected by autopay
  settlement_id BIGINT UNSIGNED,                              -- set when the bank has the money
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_orders_id (id),
  UNIQUE KEY uq_orders_gateway (school_id, gateway_order_id),
  UNIQUE KEY uq_orders_gateway_payment (school_id, gateway_payment_id),
  UNIQUE KEY uq_orders_payment (school_id, payment_id),
  KEY ix_orders_open (status, created_at),
  FOREIGN KEY (school_id, account_id) REFERENCES school_payment_accounts (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, payment_id) REFERENCES payments (school_id, id),
  FOREIGN KEY (school_id, mandate_id) REFERENCES fee_mandates (school_id, id),
  FOREIGN KEY (school_id, settlement_id) REFERENCES settlements (school_id, id),
  CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE payment_order_items (
  school_id BIGINT UNSIGNED NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  student_fee_id BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  PRIMARY KEY (school_id, order_id, student_fee_id),
  FOREIGN KEY (school_id, order_id) REFERENCES payment_orders (school_id, id),
  FOREIGN KEY (school_id, student_fee_id) REFERENCES student_fees (school_id, id),
  CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE payment_webhook_events (
  school_id BIGINT UNSIGNED NOT NULL,
  event_id VARCHAR(100) CHARACTER SET ascii NOT NULL,         -- the same event twice does nothing
  account_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(60) NOT NULL,
  payload JSON NOT NULL,
  processed_at DATETIME(3),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, event_id),
  FOREIGN KEY (school_id, account_id) REFERENCES school_payment_accounts (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- The row is locked while a receipt is made, so two payments at once get two numbers without a gap.
CREATE TABLE number_sequences (
  school_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(40) CHARACTER SET ascii NOT NULL,              -- receipt:2026-27
  next_value INT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (school_id, name),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE receipts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  payment_id BIGINT UNSIGNED NOT NULL,
  receipt_no VARCHAR(40) NOT NULL,
  file_id BIGINT UNSIGNED,                                    -- NULL until the PDF is made
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_receipts_id (id),
  UNIQUE KEY uq_receipts_no (school_id, receipt_no),
  UNIQUE KEY uq_receipts_payment (school_id, payment_id),
  FOREIGN KEY (school_id, payment_id) REFERENCES payments (school_id, id),
  FOREIGN KEY (school_id, file_id) REFERENCES files (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ───────────────────────── Homework ─────────────────────────

CREATE TABLE homework (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED NOT NULL,                        -- the section gives the class
  subject_id BIGINT UNSIGNED NOT NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  title VARCHAR(150) NOT NULL,
  body TEXT,
  due_on DATE NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at DATETIME(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_homework_id (id),
  KEY ix_homework_section (school_id, section_id, due_on),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE homework_files (
  school_id BIGINT UNSIGNED NOT NULL,
  homework_id BIGINT UNSIGNED NOT NULL,
  file_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (school_id, homework_id, file_id),
  FOREIGN KEY (school_id, homework_id) REFERENCES homework (school_id, id),
  FOREIGN KEY (school_id, file_id) REFERENCES files (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE homework_submissions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  homework_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  answer TEXT,
  status ENUM('SUBMITTED','CHECKED','REDO','NOT_DONE') NOT NULL,
  remarks VARCHAR(500),
  submitted_at DATETIME(3),
  checked_by BIGINT UNSIGNED,
  checked_at DATETIME(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_submissions_id (id),
  UNIQUE KEY uq_submissions_student (school_id, homework_id, student_id),
  KEY ix_submissions_student (school_id, student_id),
  FOREIGN KEY (school_id, homework_id) REFERENCES homework (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, checked_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE homework_submission_files (
  school_id BIGINT UNSIGNED NOT NULL,
  submission_id BIGINT UNSIGNED NOT NULL,
  file_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (school_id, submission_id, file_id),
  FOREIGN KEY (school_id, submission_id) REFERENCES homework_submissions (school_id, id),
  FOREIGN KEY (school_id, file_id) REFERENCES files (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ───────────────────────── Exams and results ─────────────────────────

CREATE TABLE grade_scales (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(60) NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_grade_scales_id (id),
  UNIQUE KEY uq_grade_scales_name (school_id, name),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE grade_bands (
  school_id BIGINT UNSIGNED NOT NULL,
  grade_scale_id BIGINT UNSIGNED NOT NULL,
  min_percent DECIMAL(5,2) NOT NULL,                          -- the highest band at or below the score wins
  grade VARCHAR(10) NOT NULL,
  remark VARCHAR(60),
  PRIMARY KEY (school_id, grade_scale_id, min_percent),
  FOREIGN KEY (school_id, grade_scale_id) REFERENCES grade_scales (school_id, id),
  CHECK (min_percent BETWEEN 0 AND 100)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE report_card_templates (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(80) NOT NULL,
  board ENUM('HBSE','CBSE','OTHER') NOT NULL,
  layout JSON NOT NULL,                                       -- headings, columns, signatures, footer
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_templates_id (id),
  UNIQUE KEY uq_templates_name (school_id, name),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE exams (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(80) NOT NULL,
  name_hi VARCHAR(80),
  grade_scale_id BIGINT UNSIGNED NOT NULL,
  template_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_exams_id (id),
  UNIQUE KEY uq_exams_name (school_id, academic_year_id, name),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, grade_scale_id) REFERENCES grade_scales (school_id, id),
  FOREIGN KEY (school_id, template_id) REFERENCES report_card_templates (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE exam_subjects (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  exam_id BIGINT UNSIGNED NOT NULL,
  class_id BIGINT UNSIGNED NOT NULL,
  subject_id BIGINT UNSIGNED NOT NULL,
  max_marks DECIMAL(6,2) NOT NULL,
  passing_marks DECIMAL(6,2) NOT NULL,
  exam_date DATE,                                             -- the datesheet
  starts_at TIME,
  ends_at TIME,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_exam_subjects_id (id),
  UNIQUE KEY uq_exam_subjects (school_id, exam_id, class_id, subject_id),
  FOREIGN KEY (school_id, exam_id) REFERENCES exams (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  CHECK (max_marks > 0 AND passing_marks BETWEEN 0 AND max_marks)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- The working copy. Parents and students never read this table.
CREATE TABLE marks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  exam_subject_id BIGINT UNSIGNED NOT NULL,
  enrollment_id BIGINT UNSIGNED NOT NULL,
  marks DECIMAL(6,2),
  is_absent BOOLEAN NOT NULL DEFAULT FALSE,
  entered_by BIGINT UNSIGNED NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_marks_id (id),
  UNIQUE KEY uq_marks_student (school_id, exam_subject_id, enrollment_id),
  FOREIGN KEY (school_id, exam_subject_id) REFERENCES exam_subjects (school_id, id),
  FOREIGN KEY (school_id, enrollment_id) REFERENCES student_enrollments (school_id, id),
  FOREIGN KEY (school_id, entered_by) REFERENCES users (school_id, id),
  CHECK (is_absent = (marks IS NULL)),
  CHECK (marks >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Written when the school publishes. No row here means the result is still hidden.
CREATE TABLE published_results (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  exam_id BIGINT UNSIGNED NOT NULL,
  enrollment_id BIGINT UNSIGNED NOT NULL,
  result JSON NOT NULL,                                       -- subjects and marks as published
  total DECIMAL(8,2) NOT NULL,
  max_total DECIMAL(8,2) NOT NULL,
  percent DECIMAL(5,2) NOT NULL,
  grade VARCHAR(10),
  passed BOOLEAN NOT NULL,
  version SMALLINT UNSIGNED NOT NULL DEFAULT 1,               -- goes up when changed after publishing
  file_id BIGINT UNSIGNED,                                    -- report card PDF
  published_by BIGINT UNSIGNED NOT NULL,
  published_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_results_id (id),
  UNIQUE KEY uq_results_student (school_id, exam_id, enrollment_id),
  FOREIGN KEY (school_id, exam_id) REFERENCES exams (school_id, id),
  FOREIGN KEY (school_id, enrollment_id) REFERENCES student_enrollments (school_id, id),
  FOREIGN KEY (school_id, file_id) REFERENCES files (school_id, id),
  FOREIGN KEY (school_id, published_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ───────────────────────── Notices and messages ─────────────────────────

CREATE TABLE notices (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  title VARCHAR(150) NOT NULL,
  body TEXT NOT NULL,
  file_id BIGINT UNSIGNED,
  audience ENUM('SCHOOL','CLASS','SECTION','ROLE') NOT NULL,
  class_id BIGINT UNSIGNED,
  section_id BIGINT UNSIGNED,
  role ENUM('SCHOOL_ADMIN','PRINCIPAL','ACCOUNTANT','TEACHER','DRIVER','PARENT','STUDENT'),
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  publish_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_on DATE,
  created_by BIGINT UNSIGNED NOT NULL,
  deleted_at DATETIME(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_notices_id (id),
  KEY ix_notices_live (school_id, publish_at),
  FOREIGN KEY (school_id, file_id) REFERENCES files (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id),
  CHECK ((audience = 'CLASS') = (class_id IS NOT NULL)),
  CHECK ((audience = 'SECTION') = (section_id IS NOT NULL)),
  CHECK ((audience = 'ROLE') = (role IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE thoughts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  text_hi VARCHAR(500),
  text_en VARCHAR(500),
  file_id BIGINT UNSIGNED,
  show_on DATE,                                               -- NULL = in the list used on other days
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_thoughts_id (id),
  UNIQUE KEY uq_thoughts_day (school_id, show_on),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  FOREIGN KEY (school_id, file_id) REFERENCES files (school_id, id),
  CHECK (text_hi IS NOT NULL OR text_en IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- SMS and WhatsApp only accept texts approved beforehand, each with its own ID.
CREATE TABLE message_templates (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(40) CHARACTER SET ascii NOT NULL,              -- absence, fee_due ...
  channel ENUM('SMS','WHATSAPP') NOT NULL,
  language ENUM('hi','en') NOT NULL,
  provider_template_id VARCHAR(80) CHARACTER SET ascii NOT NULL,
  body VARCHAR(1000) NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_msg_templates_id (id),
  UNIQUE KEY uq_msg_templates (school_id, kind, channel, language),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- One message as written or triggered. Who received it is in notification_deliveries.
CREATE TABLE notifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(40) CHARACTER SET ascii NOT NULL,              -- absence, fee_due, notice, manual ...
  title VARCHAR(150) NOT NULL,
  body VARCHAR(1000) NOT NULL,
  link VARCHAR(200),                                          -- screen to open in the app
  audience ENUM('SCHOOL','CLASS','SECTION','ROLE','USER') NOT NULL,
  class_id BIGINT UNSIGNED,
  section_id BIGINT UNSIGNED,
  role ENUM('SCHOOL_ADMIN','PRINCIPAL','ACCOUNTANT','TEACHER','DRIVER','PARENT','STUDENT'),
  user_id BIGINT UNSIGNED,
  is_urgent BOOLEAN NOT NULL DEFAULT FALSE,                   -- goes out in quiet hours too
  send_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  status ENUM('SCHEDULED','SENT','CANCELLED') NOT NULL DEFAULT 'SCHEDULED',
  created_by BIGINT UNSIGNED,                                 -- NULL = sent by the system
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_notifications_id (id),
  KEY ix_notifications_recent (school_id, send_at),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id),
  CHECK ((audience = 'CLASS') = (class_id IS NOT NULL)),
  CHECK ((audience = 'SECTION') = (section_id IS NOT NULL)),
  CHECK ((audience = 'ROLE') = (role IS NOT NULL)),
  CHECK ((audience = 'USER') = (user_id IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE notification_deliveries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  notification_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  channel ENUM('IN_APP','PUSH','WHATSAPP','SMS') NOT NULL,
  status ENUM('QUEUED','SENT','DELIVERED','FAILED','NO_CREDIT') NOT NULL DEFAULT 'QUEUED',
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  provider_message_id VARCHAR(120) CHARACTER SET ascii,
  error VARCHAR(300),
  read_at DATETIME(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_deliveries_id (id),
  UNIQUE KEY uq_deliveries_once (school_id, notification_id, user_id, channel),
  KEY ix_deliveries_inbox (school_id, user_id, channel, read_at),
  KEY ix_deliveries_provider (provider_message_id),
  FOREIGN KEY (school_id, notification_id) REFERENCES notifications (school_id, id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Credits bought (+) and used (-).
CREATE TABLE message_credits (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  change_by INT NOT NULL,
  reason ENUM('PLAN','PURCHASE','USED','RETURNED','ADJUSTED') NOT NULL,
  delivery_id BIGINT UNSIGNED,
  invoice_id BIGINT UNSIGNED,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_credits_id (id),
  UNIQUE KEY uq_credits_delivery (school_id, delivery_id, reason), -- a message is charged once
  FOREIGN KEY (school_id) REFERENCES schools (id),
  FOREIGN KEY (school_id, delivery_id) REFERENCES notification_deliveries (school_id, id),
  FOREIGN KEY (school_id, invoice_id) REFERENCES subscription_invoices (school_id, id),
  CHECK (change_by <> 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ───────────────────────── Buses and driver mode ─────────────────────────

CREATE TABLE buses (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(40) NOT NULL,                                  -- Bus 4
  registration_no VARCHAR(20) CHARACTER SET ascii NOT NULL,
  seats SMALLINT UNSIGNED,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_buses_id (id),
  UNIQUE KEY uq_buses_registration (school_id, registration_no),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- One planned trip: which bus and driver, and the hours in which location is accepted.
CREATE TABLE bus_trips (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  bus_id BIGINT UNSIGNED NOT NULL,
  driver_user_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(60) NOT NULL,                                  -- Morning 1
  direction ENUM('PICKUP','DROP') NOT NULL,
  weekdays TINYINT UNSIGNED NOT NULL DEFAULT 63,              -- bits, Monday = 1 ... Sunday = 64
  track_from TIME NOT NULL,                                   -- 06:00, India time, set by the school
  track_to TIME NOT NULL,                                     -- 10:00
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_bus_trips_id (id),
  KEY ix_bus_trips_driver (school_id, driver_user_id),
  FOREIGN KEY (school_id, bus_id) REFERENCES buses (school_id, id),
  FOREIGN KEY (school_id, driver_user_id) REFERENCES users (school_id, id),
  CHECK (track_to > track_from),
  CHECK (weekdays BETWEEN 1 AND 127)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE bus_stops (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  trip_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(100) NOT NULL,
  lat DECIMAL(9,6) NOT NULL,
  lng DECIMAL(9,6) NOT NULL,
  due_at TIME NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_bus_stops_id (id),
  UNIQUE KEY uq_bus_stops_trip (school_id, trip_id, id),
  KEY ix_bus_stops_order (school_id, trip_id, due_at),
  FOREIGN KEY (school_id, trip_id) REFERENCES bus_trips (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Which child rides which trip. A parent may see only these trips.
CREATE TABLE bus_students (
  school_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  trip_id BIGINT UNSIGNED NOT NULL,
  stop_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (school_id, student_id, trip_id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, trip_id, stop_id) REFERENCES bus_stops (school_id, trip_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- One trip on one day, from the driver's Start to the end of the window.
CREATE TABLE bus_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  trip_id BIGINT UNSIGNED NOT NULL,
  on_date DATE NOT NULL,
  driver_user_id BIGINT UNSIGNED NOT NULL,                    -- who really drove
  started_at DATETIME(3) NOT NULL,
  ended_at DATETIME(3),
  last_lat DECIMAL(9,6),                                      -- the map reads this, not the history
  last_lng DECIMAL(9,6),
  last_at DATETIME(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_bus_runs_id (id),
  UNIQUE KEY uq_bus_runs_day (school_id, trip_id, on_date),
  FOREIGN KEY (school_id, trip_id) REFERENCES bus_trips (school_id, id),
  FOREIGN KEY (school_id, driver_user_id) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- About one row a minute. Deleted after the number of days in school_settings.
CREATE TABLE bus_locations (
  school_id BIGINT UNSIGNED NOT NULL,
  run_id BIGINT UNSIGNED NOT NULL,
  recorded_at DATETIME(3) NOT NULL,
  lat DECIMAL(9,6) NOT NULL,
  lng DECIMAL(9,6) NOT NULL,
  speed_kmh SMALLINT UNSIGNED,
  PRIMARY KEY (school_id, run_id, recorded_at),
  KEY ix_bus_locations_old (recorded_at),
  FOREIGN KEY (school_id, run_id) REFERENCES bus_runs (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ───────────────────────── Complaints and privacy ─────────────────────────

CREATE TABLE complaints (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  raised_by BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED,
  category VARCHAR(40) NOT NULL,
  message TEXT NOT NULL,
  file_id BIGINT UNSIGNED,
  priority ENUM('LOW','NORMAL','HIGH') NOT NULL DEFAULT 'NORMAL',
  status ENUM('OPEN','IN_PROGRESS','RESOLVED','CLOSED','REOPENED') NOT NULL DEFAULT 'OPEN',
  assigned_to BIGINT UNSIGNED,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_complaints_id (id),
  KEY ix_complaints_status (school_id, status, updated_at),
  KEY ix_complaints_raised (school_id, raised_by),
  FOREIGN KEY (school_id, raised_by) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, file_id) REFERENCES files (school_id, id),
  FOREIGN KEY (school_id, assigned_to) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE complaint_replies (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  complaint_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  message TEXT NOT NULL,
  file_id BIGINT UNSIGNED,
  is_internal BOOLEAN NOT NULL DEFAULT FALSE,                 -- never sent to parents
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_replies_id (id),
  KEY ix_replies_complaint (school_id, complaint_id, id),
  FOREIGN KEY (school_id, complaint_id) REFERENCES complaints (school_id, id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, file_id) REFERENCES files (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE consents (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  guardian_id BIGINT UNSIGNED NOT NULL,
  purpose VARCHAR(60) CHARACTER SET ascii NOT NULL,
  version VARCHAR(20) CHARACTER SET ascii NOT NULL,           -- which wording was shown
  given_via ENUM('APP','PAPER') NOT NULL,
  given_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  withdrawn_at DATETIME(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_consents_id (id),
  KEY ix_consents_student (school_id, student_id, purpose),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, guardian_id) REFERENCES guardians (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A family asking for a copy, a correction or a deletion of its data.
CREATE TABLE data_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  requested_by BIGINT UNSIGNED NOT NULL,
  kind ENUM('EXPORT','CORRECTION','DELETION') NOT NULL,
  details VARCHAR(1000),
  status ENUM('OPEN','DONE','REFUSED') NOT NULL DEFAULT 'OPEN',
  answer VARCHAR(1000),
  handled_by BIGINT UNSIGNED,
  handled_at DATETIME(3),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_data_requests_id (id),
  KEY ix_data_requests_status (school_id, status),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, requested_by) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, handled_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
