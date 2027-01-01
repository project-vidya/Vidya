-- Fees records (docs/FEES.md). The tables of fees, payments and receipts are there since 0001 and no code
-- has used them, so they are empty. This adds only what they lack.

-- A receipt whose payment was reversed stays, shown as cancelled, with who did it and why. The reason
-- stays here: it goes into no message and no log
ALTER TABLE receipts
  ADD COLUMN cancelled_at DATETIME(3),
  ADD COLUMN cancelled_by BIGINT UNSIGNED,
  ADD COLUMN cancel_reason VARCHAR(300),
  ADD FOREIGN KEY (school_id, cancelled_by) REFERENCES users (school_id, id),
  ADD CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL));

-- Which child the parents were reminded of, on which day in India: at most once a day
CREATE TABLE fee_reminders (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  sent_on DATE NOT NULL,
  sent_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_fee_reminders_id (id),
  UNIQUE KEY uq_fee_reminders_day (school_id, student_id, sent_on),
  KEY ix_fee_reminders_day (school_id, sent_on),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, sent_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- The dues of a fee, for "Make dues" and the list of what is left to pay
ALTER TABLE student_fees
  ADD KEY ix_student_fees_open (school_id, balance, due_on);

-- Whoever gives new passwords or links parents sees with it what a parent's login shows, now also the
-- fees of the own children. Whoever has one of these rights gets what it needs, as in 0021
INSERT INTO access_role_permissions (school_id, access_role_id, permission, reach)
  SELECT DISTINCT school_id, access_role_id, 'SEE_FEES', 'SCHOOL' FROM access_role_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'LINK_PARENTS') AND reach = 'SCHOOL';
INSERT INTO user_permissions (school_id, user_id, permission, reach, ends_on, given_by, given_at)
  SELECT school_id, user_id, 'SEE_FEES', 'SCHOOL', IF(COUNT(ends_on) < COUNT(*), NULL, MAX(ends_on)), MIN(given_by), MAX(given_at)
  FROM user_permissions
  WHERE permission IN ('MANAGE_LOGINS', 'LINK_PARENTS') AND reach = 'SCHOOL'
  GROUP BY school_id, user_id;
