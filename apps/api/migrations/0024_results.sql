-- Results: report cards (step 6 of PHASE_1_REDESIGN.md) and class tests. A report card is a copy of
-- the gradebook for one student, made when the office publishes it. Families read only these copies,
-- never `marks`. `published_results` from 0001 was never used and stays empty.

-- What the class teacher writes about a child for a report card: for one exam of the gradebook, or for
-- the whole year (exam 0)
CREATE TABLE report_remarks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  gradebook_id BIGINT UNSIGNED NOT NULL,
  exam_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  enrollment_id BIGINT UNSIGNED NOT NULL,
  remark VARCHAR(300) NOT NULL,
  written_by BIGINT UNSIGNED NOT NULL,
  written_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_report_remarks_id (id),
  UNIQUE KEY uq_report_remarks (school_id, gradebook_id, exam_id, enrollment_id),
  FOREIGN KEY (school_id, gradebook_id) REFERENCES gradebooks (school_id, id),
  FOREIGN KEY (school_id, enrollment_id) REFERENCES student_enrollments (school_id, id),
  FOREIGN KEY (school_id, written_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A published report card: for one exam, or the whole year (exam 0). `card` is the copy with every name
-- as printed, so a later mark, class name or logo changes nothing. Publishing again after a change
-- adds the next version with the reason, and the older ones stay for the office
CREATE TABLE report_cards (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  gradebook_id BIGINT UNSIGNED NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  exam_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  student_id BIGINT UNSIGNED NOT NULL,
  enrollment_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED NOT NULL,
  version SMALLINT UNSIGNED NOT NULL,
  card JSON NOT NULL,
  reason VARCHAR(300),
  published_by BIGINT UNSIGNED NOT NULL,
  published_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_report_cards_id (id),
  UNIQUE KEY uq_report_cards (school_id, enrollment_id, gradebook_id, exam_id, version),
  KEY ix_report_cards_student (school_id, student_id),
  KEY ix_report_cards_section (school_id, section_id, gradebook_id, exam_id),
  FOREIGN KEY (school_id, gradebook_id) REFERENCES gradebooks (school_id, id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, enrollment_id) REFERENCES student_enrollments (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, published_by) REFERENCES users (school_id, id),
  CHECK (version > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A class test that a subject teacher plans for a section: it never counts on the report card.
-- `told_at`: the families heard of the plan. `shared_at`: each family got the own child's mark, and
-- the marks change no more
CREATE TABLE class_tests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED NOT NULL,
  subject_id BIGINT UNSIGNED NOT NULL,
  held_on DATE NOT NULL,
  topic VARCHAR(150) NOT NULL,
  max_marks DECIMAL(6,2) NOT NULL,
  version INT UNSIGNED NOT NULL DEFAULT 0,                    -- goes up with every save of marks
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  told_at DATETIME(3),
  shared_at DATETIME(3),
  shared_by BIGINT UNSIGNED,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_class_tests_id (id),
  KEY ix_class_tests_section (school_id, academic_year_id, section_id, held_on),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, shared_by) REFERENCES users (school_id, id),
  CHECK (max_marks > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Marks of a class test, or absent, by the student's enrolment
CREATE TABLE class_test_marks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  class_test_id BIGINT UNSIGNED NOT NULL,
  enrollment_id BIGINT UNSIGNED NOT NULL,
  marks DECIMAL(6,2),
  is_absent BOOLEAN NOT NULL DEFAULT FALSE,
  entered_by BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_class_test_marks_id (id),
  UNIQUE KEY uq_class_test_marks (school_id, class_test_id, enrollment_id),
  FOREIGN KEY (school_id, class_test_id) REFERENCES class_tests (school_id, id),
  FOREIGN KEY (school_id, enrollment_id) REFERENCES student_enrollments (school_id, id),
  FOREIGN KEY (school_id, entered_by) REFERENCES users (school_id, id),
  CHECK (is_absent = (marks IS NULL)),
  CHECK (marks >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Whoever gives new passwords or names class teachers gives with it what a class teacher may do, now
-- also the remarks of the report cards. So who has one of these rights keeps it
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach)
  SELECT DISTINCT school_id, access_role_id, 'WRITE_REMARKS', 'SCHOOL' FROM access_role_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'CHANGE_CLASSES') AND reach = 'SCHOOL';
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by, given_at)
  SELECT school_id, user_id, 'WRITE_REMARKS', 'SCHOOL', IF(COUNT(*) = COUNT(ends_on), MAX(ends_on), NULL),
    ANY_VALUE(given_by), MAX(given_at)
  FROM user_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'CHANGE_CLASSES') AND reach = 'SCHOOL'
  GROUP BY school_id, user_id;
