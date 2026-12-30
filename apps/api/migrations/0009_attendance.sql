-- One row for each save of a register, a section on a day, also from the panel. The newest row says
-- what the register is now, and its number is the version that the next save is based on. No code has
-- written into this table before.
ALTER TABLE attendance_syncs
  ADD COLUMN id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT FIRST,
  ADD COLUMN kind ENUM('MARKED','CORRECTED','TAKEN_BACK') NOT NULL AFTER on_date,
  DROP PRIMARY KEY,
  ADD PRIMARY KEY (school_id, id),
  ADD UNIQUE KEY uq_syncs_id (id),
  ADD UNIQUE KEY uq_syncs_client (school_id, client_id),       -- sent again, it counts once
  ADD KEY ix_syncs_newest (school_id, on_date, section_id, id);
