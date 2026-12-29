-- Students log in with a code and have no password any more. The codes need DATA_KEY, so the command
-- `migrate` makes them after this file (`codes::fill`).

-- NULL: a login without a password, which no password opens
ALTER TABLE users MODIFY password_hash VARCHAR(255) NULL;

CREATE TABLE student_codes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  code_hash CHAR(64) CHARACTER SET ascii NOT NULL,            -- keyed, to find the code at login
  code_enc VARBINARY(64),                                     -- for the school to read, empty once replaced
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by BIGINT UNSIGNED,                                 -- NULL = made by the system
  replaced_at DATETIME(3),
  only_current TINYINT GENERATED ALWAYS AS (IF(replaced_at IS NULL, 1, NULL)) STORED,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_student_codes_id (id),
  UNIQUE KEY uq_student_codes_hash (school_id, code_hash),    -- also of replaced ones: never given twice
  UNIQUE KEY uq_student_codes_current (school_id, student_id, only_current),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id),
  CHECK ((replaced_at IS NULL) = (code_enc IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- The phones a code was used on. They hang on the code: after a new one every phone is new again
CREATE TABLE student_code_phones (
  school_id BIGINT UNSIGNED NOT NULL,
  code_id BIGINT UNSIGNED NOT NULL,
  phone_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  name VARCHAR(60) NOT NULL,                                  -- which kind of phone, as the phone says
  first_used_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, code_id, phone_hash),
  FOREIGN KEY (school_id, code_id) REFERENCES student_codes (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Students who are here already are logged out and lose their password. A login that also belongs to
-- a parent or somebody of the staff keeps it
UPDATE users u SET
  u.password_hash = NULL,
  u.must_change_password = FALSE,
  u.totp_enabled = FALSE,
  u.totp_secret_enc = NULL,
  u.session_epoch = u.session_epoch + 1
WHERE EXISTS (SELECT 1 FROM user_roles r
    WHERE r.school_id = u.school_id AND r.user_id = u.id AND r.role = 'STUDENT')
  AND NOT EXISTS (SELECT 1 FROM user_roles r
    WHERE r.school_id = u.school_id AND r.user_id = u.id AND r.role <> 'STUDENT');
UPDATE refresh_tokens t JOIN users u ON u.school_id = t.school_id AND u.id = t.user_id
  SET t.revoked_at = UTC_TIMESTAMP(3)
  WHERE u.password_hash IS NULL AND t.revoked_at IS NULL;
UPDATE password_requests p JOIN users u ON u.school_id = p.school_id AND u.id = p.user_id
  SET p.done_at = UTC_TIMESTAMP(3)
  WHERE u.password_hash IS NULL AND p.done_at IS NULL;
