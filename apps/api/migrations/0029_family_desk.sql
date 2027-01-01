-- The family desk: parents write to the school, ask for certificates and the TC, and read the syllabus
-- (docs/REQUESTS.md, docs/CERTIFICATES.md, docs/SYLLABUS.md).

-- Parents' requests are the `complaints` of 0001, which no code has used, so they are empty. The kind
-- stands in `category`: COMPLAINT, REQUEST or SUGGESTION. Of `status` only OPEN (waits for the school),
-- RESOLVED (the school has answered) and CLOSED are used. The same request sent twice counts once.
ALTER TABLE complaints
  ADD COLUMN client_id CHAR(36) CHARACTER SET ascii NOT NULL AFTER school_id,
  MODIFY category VARCHAR(40) CHARACTER SET ascii NOT NULL,
  ADD UNIQUE KEY uq_complaints_client (school_id, client_id),
  ADD KEY ix_complaints_open (school_id, status, id),
  ADD KEY ix_complaints_student (school_id, student_id);

-- A certificate a family asks for, or the office makes itself. Numbers are given once, when it is
-- issued, one row of `number_sequences` for each kind and school year.
CREATE TABLE certificate_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  client_id CHAR(36) CHARACTER SET ascii NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  kind ENUM('BONAFIDE','CHARACTER','TC') NOT NULL,
  purpose VARCHAR(200) NOT NULL,                              -- for a TC: why the student leaves
  state ENUM('WAITING','ISSUED','REFUSED','CANCELLED') NOT NULL DEFAULT 'WAITING',
  requested_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  academic_year_id BIGINT UNSIGNED,                           -- of the number
  number VARCHAR(40) CHARACTER SET ascii,                     -- TC-2026-27-001
  decided_by BIGINT UNSIGNED,
  decided_at DATETIME(3),
  note VARCHAR(300),                                          -- why not, for the family
  dues_reason VARCHAR(300),                                   -- a TC with fees open: why all the same. Office only
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_certificates_id (id),
  UNIQUE KEY uq_certificates_client (school_id, client_id),
  UNIQUE KEY uq_certificates_number (school_id, number),
  KEY ix_certificates_state (school_id, state, id),
  KEY ix_certificates_student (school_id, student_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, requested_by) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, decided_by) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  CHECK ((state = 'ISSUED') = (number IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- The chapters of a subject for one exam of the class's gradebook, in order. Without an exam: for the
-- whole year. Per class, not per section. Saved as a whole list for one subject and exam.
CREATE TABLE syllabus_chapters (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  class_id BIGINT UNSIGNED NOT NULL,
  subject_id BIGINT UNSIGNED NOT NULL,
  exam_id BIGINT UNSIGNED,
  position SMALLINT UNSIGNED NOT NULL,
  title VARCHAR(200) NOT NULL,
  title_hi VARCHAR(200),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_syllabus_id (id),
  KEY ix_syllabus_class (school_id, academic_year_id, class_id, subject_id, exam_id, position),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  FOREIGN KEY (school_id, exam_id) REFERENCES exams (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Whoever gives new passwords or links parents sees with it what a parent's login shows, now also what the
-- parent wrote to the school. Whoever has one of these rights gets what it needs, as in 0021 and 0027
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach)
  SELECT DISTINCT school_id, access_role_id, 'SEE_REQUESTS', 'SCHOOL' FROM access_role_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'LINK_PARENTS') AND reach = 'SCHOOL';
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by, given_at)
  SELECT school_id, user_id, 'SEE_REQUESTS', 'SCHOOL', IF(COUNT(ends_on) < COUNT(*), NULL, MAX(ends_on)), MIN(given_by), MAX(given_at)
  FROM user_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'LINK_PARENTS') AND reach = 'SCHOOL'
  GROUP BY school_id, user_id;
