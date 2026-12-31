-- The homework diary: what families say about homework, beside the teacher's check, which stays
-- what counts.

-- A parent has looked at the homework a child got on a day: the day it was given, in India. Each
-- parent marks it for themselves, and the family reads "Seen by parent" as soon as one of them has.
CREATE TABLE homework_seen (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  set_on DATE NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  seen_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_homework_seen_id (id),
  UNIQUE KEY uq_homework_seen (school_id, student_id, set_on, user_id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A student says "I've done it" about a homework the teacher has not checked yet. Only a sign for
-- the teacher.
CREATE TABLE homework_said_done (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  homework_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  said_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_homework_said_done_id (id),
  UNIQUE KEY uq_homework_said_done (school_id, homework_id, student_id),
  KEY ix_homework_said_done_student (school_id, student_id),
  FOREIGN KEY (school_id, homework_id) REFERENCES homework (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
