-- Files and PDF (wave 3, stream S2), see docs/FILES.md. This was 0004_staff_photo.sql on the branch
-- photos-in-s3, which never merged: 0004 stays a gap.

-- The photo of a staff member, also of one who does not teach. Students have had the column from the
-- start. `teachers.photo_file_id` from 0001 stays unused: a teacher's photo is the one of the login
ALTER TABLE users
  ADD COLUMN photo_file_id BIGINT UNSIGNED,
  ADD FOREIGN KEY (school_id, photo_file_id) REFERENCES files (school_id, id);

-- A link that opens one PDF once, in the phone's browser, without the login. Only the hash of its
-- token is kept. It works for five minutes and only once
CREATE TABLE pdf_links (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  token_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  report_card_id BIGINT UNSIGNED NOT NULL,
  lang CHAR(2) CHARACTER SET ascii NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  used_at DATETIME(3),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_pdf_links_id (id),
  UNIQUE KEY uq_pdf_links_token (token_hash),
  KEY ix_pdf_links_old (school_id, expires_at),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, report_card_id) REFERENCES report_cards (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
