-- Homework, which people see as "Assignments". No code has used the tables homework and
-- homework_submissions before.
-- What a family sees: one section in one year, by the last day. The office and teachers: the newest first
ALTER TABLE homework
  DROP KEY ix_homework_section,
  ADD KEY ix_homework_section (school_id, section_id, academic_year_id, deleted_at, due_on),
  ADD KEY ix_homework_newest (school_id, academic_year_id, deleted_at, id);
