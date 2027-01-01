-- One short, read-only opening. Neither a password nor a token is kept here.
CREATE TABLE open_as_sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  opener_id BIGINT UNSIGNED NOT NULL,
  target_id BIGINT UNSIGNED NOT NULL,
  opener_epoch INT UNSIGNED NOT NULL,
  target_epoch INT UNSIGNED NOT NULL,
  reason VARCHAR(500) NOT NULL,
  device VARCHAR(200) NOT NULL,
  ip VARCHAR(45) NOT NULL,
  started_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  ended_at DATETIME(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_open_as_id (id),
  KEY ix_open_as_by (school_id, opener_id, ended_at, expires_at),
  KEY ix_open_as_for (school_id, target_id, ended_at, expires_at),
  KEY ix_open_as_expiry (school_id, ended_at, expires_at),
  FOREIGN KEY (school_id, opener_id) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, target_id) REFERENCES users (school_id, id),
  CHECK (opener_id <> target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE audit_logs
  ADD COLUMN open_as_id BIGINT UNSIGNED,
  ADD COLUMN target_id BIGINT UNSIGNED,
  ADD FOREIGN KEY (school_id, open_as_id) REFERENCES open_as_sessions (school_id, id),
  ADD FOREIGN KEY (school_id, target_id) REFERENCES users (school_id, id);
