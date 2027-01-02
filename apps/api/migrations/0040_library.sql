-- One row per physical copy. Accession numbers are unique within the school.
CREATE TABLE library_copies (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  accession_no VARCHAR(40) COLLATE utf8mb4_0900_as_ci NOT NULL,
  title VARCHAR(200) NOT NULL,
  author VARCHAR(160),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_library_copies_id (id),
  UNIQUE KEY uq_library_accession (school_id, accession_no),
  KEY ix_library_title (school_id, title, id),
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- An open loan holds the copy's unique slot. Returned loans keep their rows, with a NULL slot.
CREATE TABLE library_loans (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  copy_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  client_id CHAR(36) CHARACTER SET ascii NOT NULL,
  issued_by BIGINT UNSIGNED NOT NULL,
  issued_on DATE NOT NULL,
  due_on DATE NOT NULL,
  returned_on DATE,
  open_copy_id BIGINT UNSIGNED GENERATED ALWAYS AS (IF(returned_on IS NULL, copy_id, NULL)) STORED,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_library_loans_id (id),
  UNIQUE KEY uq_library_open_copy (school_id, open_copy_id),
  UNIQUE KEY uq_library_issue_client (school_id, client_id),
  KEY ix_library_copy_history (school_id, copy_id, id),
  KEY ix_library_student_loans (school_id, student_id, returned_on, id),
  FOREIGN KEY (school_id, copy_id) REFERENCES library_copies (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, issued_by) REFERENCES users (school_id, id),
  CHECK (due_on >= issued_on),
  CHECK (returned_on IS NULL OR returned_on >= issued_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;


-- These rights can hand out a parent's password. Preserve existing grants and their expiry
-- when the family view gains borrowing history.
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach)
  SELECT DISTINCT school_id, access_role_id, 'SEE_LIBRARY', 'SCHOOL' FROM access_role_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'LINK_PARENTS') AND reach = 'SCHOOL';
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by, given_at)
  SELECT school_id, user_id, 'SEE_LIBRARY', 'SCHOOL', IF(COUNT(ends_on) < COUNT(*), NULL, MAX(ends_on)), MIN(given_by), MAX(given_at)
  FROM user_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'LINK_PARENTS') AND reach = 'SCHOOL'
  GROUP BY school_id, user_id;
