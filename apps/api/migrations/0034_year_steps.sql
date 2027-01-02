-- The new school year in six steps (docs/NEW_YEAR.md): each step the office has done for the year that is
-- to start. Moving up is done when nobody is left to decide, so it has no row. The year starts only when
-- all of them are done.
CREATE TABLE year_steps (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  academic_year_id BIGINT UNSIGNED NOT NULL,                  -- the year that is to start
  step ENUM('DATES','LEAVERS','SECTIONS','SUBJECTS','FEES') NOT NULL,
  done_by BIGINT UNSIGNED NOT NULL,
  done_at DATETIME(3) NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_year_steps_id (id),
  UNIQUE KEY uq_year_steps (school_id, academic_year_id, step),
  FOREIGN KEY (school_id, academic_year_id) REFERENCES academic_years (school_id, id),
  FOREIGN KEY (school_id, done_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
