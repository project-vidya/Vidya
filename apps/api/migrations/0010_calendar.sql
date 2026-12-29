-- The school calendar. No code has used the table `holidays` before. What stands in it stays, as a
-- holiday of the whole school. Number 0004 is taken by a branch not merged yet.
RENAME TABLE holidays TO calendar_entries;
ALTER TABLE calendar_entries
  ADD COLUMN kind ENUM('HOLIDAY','SCHOOL_DAY','EVENT') NOT NULL DEFAULT 'HOLIDAY' AFTER school_id,
  DROP COLUMN is_emergency,
  DROP COLUMN allow_attendance,
  ADD COLUMN created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  RENAME INDEX uq_holidays_id TO uq_calendar_entries_id,
  RENAME INDEX ix_holidays_dates TO ix_calendar_entries_dates;
-- From now on whoever writes a row says what it is
ALTER TABLE calendar_entries ALTER COLUMN kind DROP DEFAULT;

-- The classes an entry is for. No row: the whole school. So a class that is named cannot be deleted
CREATE TABLE calendar_entry_classes (
  school_id BIGINT UNSIGNED NOT NULL,
  entry_id BIGINT UNSIGNED NOT NULL,
  class_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (school_id, entry_id, class_id),
  FOREIGN KEY (school_id, entry_id) REFERENCES calendar_entries (school_id, id),
  FOREIGN KEY (school_id, class_id) REFERENCES classes (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- The weekly days off, one sign for each day from Monday: - school, E every week, 2 the second of the
-- month, 4 the second and the fourth, 1 the first and the third
ALTER TABLE academic_years
  ADD COLUMN days_off CHAR(7) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '------E' AFTER ends_on,
  ADD CHECK (days_off REGEXP '^[-E124]{7}$');
