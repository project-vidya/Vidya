-- Parent-teacher meetings (docs/PTM.md): one day for the whole school, set by the office, or each class
-- teacher sets one for the own section. Parents book a time with the class teacher when the PTM has slots.

-- How PTM works in this school. No row: one day for the whole school, set by the office
CREATE TABLE ptm_settings (
  school_id BIGINT UNSIGNED NOT NULL,
  mode ENUM('SCHOOL','CLASS') NOT NULL,
  changed_by BIGINT UNSIGNED NOT NULL,
  changed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  FOREIGN KEY (school_id, changed_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- One PTM: for the whole school (no section), or for one section. Times are in India. Without
-- `slot_minutes` parents come any time in these hours; with it they book a time. A PTM is never deleted:
-- cancelled, it stays readable with its bookings.
CREATE TABLE ptm_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  client_id CHAR(36) CHARACTER SET ascii NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED,
  on_date DATE NOT NULL,
  starts_at TIME NOT NULL,
  ends_at TIME NOT NULL,
  slot_minutes TINYINT UNSIGNED,
  room VARCHAR(60),                                          -- empty: each class teacher's classroom
  note VARCHAR(300),                                         -- for the parents
  calendar_entry_id BIGINT UNSIGNED,
  state ENUM('ON','CANCELLED') NOT NULL DEFAULT 'ON',
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  cancelled_by BIGINT UNSIGNED,
  cancelled_at DATETIME(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_ptm_events_id (id),
  UNIQUE KEY uq_ptm_events_client (school_id, client_id),
  KEY ix_ptm_events_day (school_id, on_date),
  KEY ix_ptm_events_section (school_id, section_id, on_date),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, cancelled_by) REFERENCES users (school_id, id),
  CHECK (ends_at > starts_at),
  CHECK (slot_minutes IS NULL OR slot_minutes BETWEEN 5 AND 60),
  CHECK ((state = 'CANCELLED') = (cancelled_at IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A time a parent booked with the class teacher of the child's section. One child once per PTM, and one
-- time of a section once. Taken back, the row goes.
CREATE TABLE ptm_bookings (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  event_id BIGINT UNSIGNED NOT NULL,
  section_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  booked_by BIGINT UNSIGNED NOT NULL,
  slot_at TIME NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_ptm_bookings_id (id),
  UNIQUE KEY uq_ptm_bookings_slot (school_id, event_id, section_id, slot_at),
  UNIQUE KEY uq_ptm_bookings_child (school_id, event_id, student_id),
  FOREIGN KEY (school_id, event_id) REFERENCES ptm_events (school_id, id),
  FOREIGN KEY (school_id, section_id) REFERENCES sections (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, booked_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Whoever gives new passwords or links parents sees with it what a parent's login shows, now also the
-- times the parent booked. Whoever names class teachers gives them what a class teacher has, now also
-- the PTM of the section. Whoever has one of these rights gets what it needs, as in 0029
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach)
  SELECT DISTINCT school_id, access_role_id, 'SEE_PTM', 'SCHOOL' FROM access_role_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'LINK_PARENTS', 'CHANGE_CLASSES') AND reach = 'SCHOOL';
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach)
  SELECT DISTINCT school_id, access_role_id, 'SETUP_PTM', 'SCHOOL' FROM access_role_permissions
  WHERE permission = 'CHANGE_CLASSES' AND reach = 'SCHOOL';
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by, given_at)
  SELECT school_id, user_id, 'SEE_PTM', 'SCHOOL', IF(COUNT(ends_on) < COUNT(*), NULL, MAX(ends_on)), MIN(given_by), MAX(given_at)
  FROM user_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'LINK_PARENTS', 'CHANGE_CLASSES') AND reach = 'SCHOOL'
  GROUP BY school_id, user_id;
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by, given_at)
  SELECT school_id, user_id, 'SETUP_PTM', 'SCHOOL', IF(COUNT(ends_on) < COUNT(*), NULL, MAX(ends_on)), MIN(given_by), MAX(given_at)
  FROM user_permissions
  WHERE permission = 'CHANGE_CLASSES' AND reach = 'SCHOOL'
  GROUP BY school_id, user_id;
