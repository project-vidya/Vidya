-- People who work here and are neither a teacher nor in the office: helpers, guards, clerks
ALTER TABLE user_roles
  MODIFY role ENUM('SCHOOL_ADMIN','PRINCIPAL','ACCOUNTANT','TEACHER','DRIVER','OTHER_STAFF','PARENT','STUDENT') NOT NULL;
ALTER TABLE notices
  MODIFY role ENUM('SCHOOL_ADMIN','PRINCIPAL','ACCOUNTANT','TEACHER','DRIVER','OTHER_STAFF','PARENT','STUDENT');
ALTER TABLE notifications
  MODIFY role ENUM('SCHOOL_ADMIN','PRINCIPAL','ACCOUNTANT','TEACHER','DRIVER','OTHER_STAFF','PARENT','STUDENT');

-- One row for everybody who works here or has worked here, made together with the first staff role
CREATE TABLE staff_members (
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,                           -- name and phone are in users
  job_title VARCHAR(60),
  joined_on DATE,
  left_on DATE,                                               -- the last working day. After it the staff roles do not count
  PRIMARY KEY (school_id, user_id),
  KEY ix_staff_members_left (school_id, left_on),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id),
  CHECK (left_on >= joined_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Somebody left and came back: the days in between, which are not worked and not paid
CREATE TABLE staff_breaks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_staff_breaks_id (id),
  KEY ix_staff_breaks_user (school_id, user_id, from_date),
  FOREIGN KEY (school_id, user_id) REFERENCES staff_members (school_id, user_id),
  CHECK (to_date >= from_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Both dates were only there for teachers. No code has written left_on before
INSERT INTO staff_members (school_id, user_id, joined_on, left_on)
  SELECT r.school_id, r.user_id, MAX(t.joined_on), MAX(IF(t.left_on < t.joined_on, NULL, t.left_on))
  FROM user_roles r LEFT JOIN teachers t ON t.school_id = r.school_id AND t.user_id = r.user_id
  WHERE r.role NOT IN ('PARENT', 'STUDENT') GROUP BY r.school_id, r.user_id;
ALTER TABLE teachers DROP COLUMN joined_on, DROP COLUMN left_on;

-- One row for each save of a day, the whole school together. The newest says what the version is
CREATE TABLE staff_attendance_saves (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  on_date DATE NOT NULL,
  marked_by BIGINT UNSIGNED NOT NULL,
  marked_at DATETIME(3) NOT NULL,
  corrected BOOLEAN NOT NULL,                                 -- it was saved before, on another day, and has a reason
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_staff_saves_id (id),
  KEY ix_staff_saves_newest (school_id, on_date, id),
  FOREIGN KEY (school_id, marked_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE staff_attendance (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  on_date DATE NOT NULL,
  status ENUM('PRESENT','ABSENT','LATE','HALF_DAY','LEAVE') NOT NULL,
  marked_by BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_staff_attendance_id (id),
  UNIQUE KEY uq_staff_attendance_day (school_id, user_id, on_date),
  KEY ix_staff_attendance_date (school_id, on_date),
  FOREIGN KEY (school_id, user_id) REFERENCES staff_members (school_id, user_id),
  FOREIGN KEY (school_id, marked_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Whoever gives new passwords can read what those logins show, now also the own attendance. So who was
-- given that right keeps it. The roles have the new right from the start, unless the school changed them
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach)
  SELECT school_id, access_role_id, 'SEE_STAFF_ATTENDANCE', 'SCHOOL' FROM access_role_permissions
  WHERE permission = 'MANAGE_LOGINS' AND reach = 'SCHOOL';
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by, given_at)
  SELECT school_id, user_id, 'SEE_STAFF_ATTENDANCE', 'SCHOOL', ends_on, given_by, given_at FROM user_permissions
  WHERE permission = 'MANAGE_LOGINS' AND reach = 'SCHOOL';
