-- Nobody types a school any more. Parents and staff log in with a number and a student with the code
-- alone, so both are there only once on the whole platform. `users.login_id` stays what the school
-- calls somebody in its lists: student 1001, parent P1001, staff T12.

-- Made at random by the server. The command `migrate` gives one to everybody who is here already
-- (`numbers::fill`). Room for longer ones, for when those with six digits run out
ALTER TABLE users
  ADD COLUMN login_number VARCHAR(12) CHARACTER SET ascii NULL AFTER login_id, -- NULL for a student
  ADD UNIQUE KEY uq_users_number (login_number);

-- The old codes had six signs and were kept with their school, so none of them can go on. After this
-- file `codes::fill` makes new ones. Phones that are logged in stay so
UPDATE student_codes SET replaced_at = UTC_TIMESTAMP(3), code_enc = NULL WHERE replaced_at IS NULL;
ALTER TABLE student_codes
  DROP KEY uq_student_codes_hash,
  ADD UNIQUE KEY uq_student_codes_hash (code_hash);           -- also of replaced ones: never given twice
