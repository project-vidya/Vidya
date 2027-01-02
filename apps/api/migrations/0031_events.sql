-- Events and photos (wave 3, stream S5), see docs/EVENTS.md. An album is the photos of one EVENT entry of
-- the calendar: who sees it follows who the entry is for. Photos are never public: the server shows one
-- only after checking who asks.

-- One photo of an event, in its place in the album. The picture itself is a row of `files` (purpose
-- EVENT_PHOTO), kept big and small in storage. Removed, both rows go, and the pictures with them
CREATE TABLE event_photos (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  entry_id BIGINT UNSIGNED NOT NULL,
  file_id BIGINT UNSIGNED NOT NULL,
  position INT UNSIGNED NOT NULL,
  uploaded_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_event_photos_id (id),
  UNIQUE KEY uq_event_photos_file (school_id, file_id),
  KEY ix_event_photos_album (school_id, entry_id, position),
  FOREIGN KEY (school_id, entry_id) REFERENCES calendar_entries (school_id, id),
  FOREIGN KEY (school_id, file_id) REFERENCES files (school_id, id),
  FOREIGN KEY (school_id, uploaded_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
