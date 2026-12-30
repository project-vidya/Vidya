-- The logo of a school, for the shared app and the panels. `school_branding.logo_key` is the short
-- fingerprint of this picture and stays empty without one, so that nobody reads the picture to see whether it changed.
CREATE TABLE school_logos (
  school_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  png MEDIUMBLOB NOT NULL,
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
