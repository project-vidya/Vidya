-- The photo of a staff member. Students have had the column from the start.
ALTER TABLE users
  ADD COLUMN photo_file_id BIGINT UNSIGNED,
  ADD FOREIGN KEY (school_id, photo_file_id) REFERENCES files (school_id, id);
