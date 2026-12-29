-- Leave of the people who work here, and who takes the lessons of a teacher who is away. How many days a
-- leave has is always worked out, never stored: a holiday entered later gives the day back
CREATE TABLE leave_types (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(40) NOT NULL,
  name_hi VARCHAR(40),
  is_paid BOOLEAN NOT NULL,
  days_per_year DECIMAL(4,1),                                 -- NULL: no limit
  counts_days_off BOOLEAN NOT NULL,                           -- every day of the calendar counts, such as for maternity leave
  is_active BOOLEAN NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_leave_types_id (id),
  UNIQUE KEY uq_leave_types_name (school_id, name),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  CHECK (days_per_year >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Only where one person has another number of days than the type says
CREATE TABLE leave_entitlements (
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  leave_type_id BIGINT UNSIGNED NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  days DECIMAL(4,1) NOT NULL,
  PRIMARY KEY (school_id, user_id, leave_type_id, academic_year_id),
  FOREIGN KEY (school_id, user_id) REFERENCES staff_members (school_id, user_id),
  FOREIGN KEY (school_id, leave_type_id) REFERENCES leave_types (school_id, id),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  CHECK (days >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE staff_leaves (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  leave_type_id BIGINT UNSIGNED NOT NULL,
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  half ENUM('FIRST','SECOND'),                                -- NULL: whole days
  reason VARCHAR(500) NOT NULL,
  status ENUM('PENDING','APPROVED','REFUSED','CANCELLED') NOT NULL,
  requested_by BIGINT UNSIGNED NOT NULL,                      -- the person, or the office for somebody without a phone
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  decided_by BIGINT UNSIGNED,                                 -- who approved, refused or cancelled it, the last one
  decided_at DATETIME(3),
  decision_note VARCHAR(300),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_staff_leaves_id (id),
  KEY ix_staff_leaves_person (school_id, user_id, from_date),
  KEY ix_staff_leaves_status (school_id, status, from_date),
  FOREIGN KEY (school_id, user_id) REFERENCES staff_members (school_id, user_id),
  FOREIGN KEY (school_id, leave_type_id) REFERENCES leave_types (school_id, id),
  FOREIGN KEY (school_id, requested_by) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, decided_by) REFERENCES users (school_id, id),
  CHECK (to_date >= from_date),
  CHECK (half IS NULL OR to_date = from_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- One lesson on one day, taken by somebody else
CREATE TABLE lesson_substitutes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  on_date DATE NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED NOT NULL,
  period_id BIGINT UNSIGNED NOT NULL,
  absent_teacher_id BIGINT UNSIGNED NOT NULL,
  teacher_id BIGINT UNSIGNED NOT NULL,                        -- who takes the lesson
  created_by BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_substitutes_id (id),
  UNIQUE KEY uq_substitutes_lesson (school_id, on_date, section_id, period_id),
  UNIQUE KEY uq_substitutes_teacher (school_id, on_date, period_id, teacher_id), -- nobody is in two rooms
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, period_id) REFERENCES timetable_periods (school_id, id),
  FOREIGN KEY (school_id, absent_teacher_id) REFERENCES teachers (school_id, id),
  FOREIGN KEY (school_id, teacher_id) REFERENCES teachers (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Whoever gives new passwords can read what those logins show, now also the own leave. So who was given
-- that right keeps it. The roles have the new right from the start, unless the school changed them
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach)
  SELECT school_id, access_role_id, 'SEE_STAFF_LEAVE', 'SCHOOL' FROM access_role_permissions
  WHERE permission = 'MANAGE_LOGINS' AND reach = 'SCHOOL';
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by, given_at)
  SELECT school_id, user_id, 'SEE_STAFF_LEAVE', 'SCHOOL', ends_on, given_by, given_at FROM user_permissions
  WHERE permission = 'MANAGE_LOGINS' AND reach = 'SCHOOL';
