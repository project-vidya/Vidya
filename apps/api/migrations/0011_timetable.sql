-- The timetable. No code has used the tables timetable_periods and timetable_entries before.
-- A lesson that nobody teaches yet has no teacher. Many of them can be at the same time.
ALTER TABLE timetable_entries MODIFY COLUMN teacher_id BIGINT UNSIGNED NULL;
-- Moving every period by one would break this key halfway. The server refuses two at the same time
ALTER TABLE timetable_periods DROP INDEX uq_periods_start;
