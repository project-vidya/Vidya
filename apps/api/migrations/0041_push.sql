-- The device row identifies one installation, including after it revokes its current token.
-- A new ownership generation fences jobs queued for its previous registration.
ALTER TABLE device_tokens
  MODIFY token VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN installation_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN session_family CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN session_order BIGINT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN generation BIGINT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN demo BOOLEAN NOT NULL DEFAULT FALSE,
  ADD UNIQUE KEY uq_device_installation (installation_hash),
  ADD KEY ix_device_family (school_id, user_id, session_family);

ALTER TABLE jobs
  ADD KEY ix_jobs_kind_due (kind, status, run_at),
  ADD KEY ix_jobs_kind_lease (kind, status, locked_until);
