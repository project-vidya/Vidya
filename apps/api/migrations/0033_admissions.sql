-- Admissions: a family asks about a place, visits, fills the form, and the child is admitted
-- (docs/ADMISSIONS.md). Admitting adds the student through the same checks as a student typed by hand, and
-- `student_id` then points at that student: an enquiry is admitted once.
CREATE TABLE admission_enquiries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  client_id CHAR(36) CHARACTER SET ascii NOT NULL,            -- the same enquiry sent twice counts once
  name VARCHAR(100) NOT NULL,                                 -- of the child
  name_hi VARCHAR(100),
  class_id BIGINT UNSIGNED NOT NULL,                          -- the class wanted
  academic_year_id BIGINT UNSIGNED NOT NULL,                  -- the school year wanted: the current or the next one
  parent_name VARCHAR(100) NOT NULL,
  relation ENUM('MOTHER','FATHER','GUARDIAN'),
  phone VARCHAR(16) CHARACTER SET ascii NOT NULL,             -- ten digits, as a parent's phone
  source ENUM('VISIT','PHONE','WEBSITE','REFERRED','OTHER') NOT NULL DEFAULT 'VISIT',
  date_of_birth DATE,                                         -- from the form
  gender ENUM('FEMALE','MALE','OTHER'),                       -- from the form
  notes VARCHAR(500),                                         -- of the office, never in the log
  stage ENUM('NEW','VISITED','FORM_FILLED','ADMITTED','CLOSED') NOT NULL DEFAULT 'NEW',
  enquired_on DATE NOT NULL,
  visited_on DATE,
  form_on DATE,
  admitted_on DATE,
  closed_on DATE,                                             -- the family does not come
  student_id BIGINT UNSIGNED,
  added_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_enquiries_id (id),
  UNIQUE KEY uq_enquiries_client (school_id, client_id),
  UNIQUE KEY uq_enquiries_student (school_id, student_id),
  KEY ix_enquiries_stage (school_id, stage, id),
  KEY ix_enquiries_phone (school_id, phone),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, added_by) REFERENCES users (school_id, id),
  CHECK ((stage = 'ADMITTED') = (student_id IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
