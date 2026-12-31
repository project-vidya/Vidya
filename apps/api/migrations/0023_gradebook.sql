-- A gradebook for each class and school year: its grade scale, its exams with their subjects, highest
-- and passing marks and how much each exam counts. A section is a page in it, a subject a sheet that
-- its teacher fills in. No code used exams, exam_subjects or marks before this.

CREATE TABLE gradebooks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  class_id BIGINT UNSIGNED NOT NULL,
  class_name VARCHAR(40) NOT NULL,                            -- as the class was called that year
  grade_scale_id BIGINT UNSIGNED,                             -- needed once a subject has only grades
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_gradebooks_id (id),
  UNIQUE KEY uq_gradebooks_class (school_id, academic_year_id, class_id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, grade_scale_id) REFERENCES grade_scales (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- An exam is one of a gradebook now. Scale and report card come from elsewhere
ALTER TABLE exams
  ADD COLUMN gradebook_id BIGINT UNSIGNED NOT NULL AFTER academic_year_id,
  ADD COLUMN weight DECIMAL(5,2) NOT NULL DEFAULT 100 AFTER name_hi,     -- percent of the year's result
  ADD COLUMN position SMALLINT UNSIGNED NOT NULL DEFAULT 0 AFTER weight,
  MODIFY grade_scale_id BIGINT UNSIGNED NULL,
  MODIFY template_id BIGINT UNSIGNED NULL,
  ADD UNIQUE KEY uq_exams_gradebook (school_id, gradebook_id, name),
  ADD KEY ix_exams_year (school_id, academic_year_id),
  ADD FOREIGN KEY (school_id, gradebook_id) REFERENCES gradebooks (school_id, id),
  ADD CHECK (weight BETWEEN 0 AND 100);
ALTER TABLE exams DROP INDEX uq_exams_name;

-- A subject can have parts, such as written and internal: one row each. '' is the whole subject.
-- Without highest marks the subject gets only a grade, such as art
ALTER TABLE exam_subjects
  ADD COLUMN part VARCHAR(40) NOT NULL DEFAULT '' AFTER subject_id,
  MODIFY max_marks DECIMAL(6,2) NULL,
  MODIFY passing_marks DECIMAL(6,2) NULL,
  ADD UNIQUE KEY uq_exam_subject_parts (school_id, exam_id, class_id, subject_id, part),
  ADD CHECK ((max_marks IS NULL) = (passing_marks IS NULL));
ALTER TABLE exam_subjects DROP INDEX uq_exam_subjects;

-- Marks, absent, excused (a sick child, or one who came after the exam), or a grade
ALTER TABLE marks
  ADD COLUMN is_excused BOOLEAN NOT NULL DEFAULT FALSE AFTER is_absent,
  ADD COLUMN grade VARCHAR(10) NULL AFTER is_excused,
  DROP CHECK marks_chk_1,
  ADD CONSTRAINT marks_one_kind
    CHECK ((marks IS NOT NULL) + is_absent + is_excused + (grade IS NOT NULL) = 1);

-- A subject of an exam in one section, filled in by its teacher. No row: open, never saved
CREATE TABLE gradebook_sheets (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  exam_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED NOT NULL,
  subject_id BIGINT UNSIGNED NOT NULL,
  state ENUM('OPEN','HANDED_IN','LOCKED') NOT NULL DEFAULT 'OPEN',
  version INT UNSIGNED NOT NULL DEFAULT 0,                    -- goes up with every save
  changed_by BIGINT UNSIGNED NOT NULL,
  changed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_gradebook_sheets_id (id),
  UNIQUE KEY uq_gradebook_sheets (school_id, exam_id, section_id, subject_id),
  FOREIGN KEY (school_id, exam_id) REFERENCES exams (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id),
  FOREIGN KEY (school_id, changed_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Whoever gives new passwords, names teachers, moves students or changes them sees with it what those
-- logins and sections show, now also the marks. So who was given one of these rights keeps it. The
-- roles have the new rights from the start, unless the school changed them
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach)
  SELECT DISTINCT school_id, access_role_id, 'SEE_MARKS', 'SCHOOL' FROM access_role_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'CHANGE_CLASSES', 'CHANGE_STUDENTS', 'MANAGE_YEAR') AND reach = 'SCHOOL';
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach)
  SELECT DISTINCT school_id, access_role_id, m.permission, 'SCHOOL' FROM access_role_permissions
  JOIN (SELECT 'ENTER_MARKS' AS permission UNION ALL SELECT 'LOCK_MARKS') m
  WHERE access_role_permissions.permission IN ('MANAGE_LOGINS', 'CHANGE_CLASSES') AND reach = 'SCHOOL';
-- A person keeps the latest end of the rights it comes from, or none when one of them has none
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by, given_at)
  SELECT school_id, user_id, 'SEE_MARKS', 'SCHOOL', IF(COUNT(*) = COUNT(ends_on), MAX(ends_on), NULL),
    ANY_VALUE(given_by), MAX(given_at)
  FROM user_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'CHANGE_CLASSES', 'CHANGE_STUDENTS', 'MANAGE_YEAR') AND reach = 'SCHOOL'
  GROUP BY school_id, user_id;
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by, given_at)
  SELECT u.school_id, u.user_id, m.permission, 'SCHOOL', IF(COUNT(*) = COUNT(u.ends_on), MAX(u.ends_on), NULL),
    ANY_VALUE(u.given_by), MAX(u.given_at)
  FROM user_permissions u JOIN (SELECT 'ENTER_MARKS' AS permission UNION ALL SELECT 'LOCK_MARKS') m
  WHERE u.permission IN ('MANAGE_LOGINS', 'CHANGE_CLASSES') AND u.reach = 'SCHOOL'
  GROUP BY u.school_id, u.user_id, m.permission;
