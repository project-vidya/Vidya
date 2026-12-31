-- Each class has its own subjects in each school year. A student takes every compulsory one of the
-- own class, and of the optional ones those in student_subjects.
CREATE TABLE class_subjects (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  class_id BIGINT UNSIGNED NOT NULL,
  subject_id BIGINT UNSIGNED NOT NULL,
  optional BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_class_subjects_id (id),
  UNIQUE KEY uq_class_subjects (school_id, academic_year_id, class_id, subject_id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Only the optional subjects. A row counts only while the subject is optional in the class that the
-- student is in then. It goes with its enrolment, which a new plan for moving up makes again.
CREATE TABLE student_subjects (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  enrollment_id BIGINT UNSIGNED NOT NULL,
  subject_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_student_subjects_id (id),
  UNIQUE KEY uq_student_subjects (school_id, enrollment_id, subject_id),
  FOREIGN KEY (school_id, enrollment_id) REFERENCES student_enrollments (school_id, id) ON DELETE CASCADE,
  FOREIGN KEY (school_id, subject_id) REFERENCES subjects (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- What is taught, stands in a timetable or was set as an assignment stays allowed
INSERT INTO class_subjects (school_id, academic_year_id, class_id, subject_id)
SELECT a.school_id, a.academic_year_id, s.class_id, a.subject_id
  FROM teacher_assignments a JOIN sections s ON s.school_id = a.school_id AND s.id = a.section_id
  WHERE a.subject_id IS NOT NULL
UNION
SELECT l.school_id, l.academic_year_id, s.class_id, l.subject_id
  FROM timetable_entries l JOIN sections s ON s.school_id = l.school_id AND s.id = l.section_id
UNION
SELECT h.school_id, h.academic_year_id, s.class_id, h.subject_id
  FROM homework h JOIN sections s ON s.school_id = h.school_id AND s.id = h.section_id
  WHERE h.deleted_at IS NULL;
