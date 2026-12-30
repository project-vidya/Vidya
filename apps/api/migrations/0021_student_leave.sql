-- Leave of a student (docs/STUDENT_LEAVE.md). The table is there since 0001 and no code has used it, so
-- it is empty. 'REJECTED' becomes 'REFUSED', as the leave of the staff says it. Number 0020 is taken by a
-- branch not merged yet.
ALTER TABLE leave_requests
  MODIFY status ENUM('PENDING','APPROVED','REFUSED','CANCELLED') NOT NULL DEFAULT 'PENDING',
  ADD COLUMN client_id CHAR(36) CHARACTER SET ascii NOT NULL,          -- made by the phone, so a request sent twice counts once
  ADD COLUMN cancelled_by BIGINT UNSIGNED,                             -- NULL when cancelled: closed by the system
  ADD COLUMN cancelled_at DATETIME(3),
  ADD COLUMN cancel_note VARCHAR(300),
  ADD UNIQUE KEY uq_leave_requests_client (school_id, client_id),
  ADD FOREIGN KEY (school_id, cancelled_by) REFERENCES users (school_id, id);

-- Whoever gives out logins, names teachers, moves students or links parents needs to see student leave
-- now, and the first two also to decide about it. Whoever has one of these rights gets what it needs
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach)
  SELECT DISTINCT school_id, access_role_id, 'SEE_STUDENT_LEAVE', 'SCHOOL' FROM access_role_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'CHANGE_CLASSES', 'CHANGE_STUDENTS', 'MANAGE_YEAR', 'LINK_PARENTS') AND reach = 'SCHOOL';
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach)
  SELECT DISTINCT school_id, access_role_id, 'DECIDE_STUDENT_LEAVE', 'SCHOOL' FROM access_role_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'CHANGE_CLASSES') AND reach = 'SCHOOL';
-- One person can have several of them: then the latest end, and no end wins
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by, given_at)
  SELECT school_id, user_id, 'SEE_STUDENT_LEAVE', 'SCHOOL', IF(COUNT(ends_on) < COUNT(*), NULL, MAX(ends_on)), MIN(given_by), MAX(given_at)
  FROM user_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'CHANGE_CLASSES', 'CHANGE_STUDENTS', 'MANAGE_YEAR', 'LINK_PARENTS') AND reach = 'SCHOOL'
  GROUP BY school_id, user_id;
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by, given_at)
  SELECT school_id, user_id, 'DECIDE_STUDENT_LEAVE', 'SCHOOL', IF(COUNT(ends_on) < COUNT(*), NULL, MAX(ends_on)), MIN(given_by), MAX(given_at)
  FROM user_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'CHANGE_CLASSES') AND reach = 'SCHOOL'
  GROUP BY school_id, user_id;
