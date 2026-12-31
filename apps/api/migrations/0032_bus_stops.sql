-- Bus stops, who got on, and the message that the bus is near (docs/BUS_STOPS.md). `bus_stops` is there
-- since 0001 and no code has used it, so it is empty. Its place is compared with the bus, so it becomes
-- a number MySQL gives back as one, as `bus_runs` did in 0003.
ALTER TABLE bus_stops
  MODIFY lat DOUBLE NOT NULL,
  MODIFY lng DOUBLE NOT NULL;

-- What the driver tapped for a child on one run. No row: not on the bus yet
CREATE TABLE bus_boardings (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  run_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  state ENUM('ON','NOT_COMING') NOT NULL,
  at DATETIME(3) NOT NULL,
  by_user_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_bus_boardings_id (id),
  UNIQUE KEY uq_bus_boardings_child (school_id, run_id, student_id),
  FOREIGN KEY (school_id, run_id) REFERENCES bus_runs (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, by_user_id) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- A parent wants to hear when the bus of this child is near, and when the child gets on. No row: off
CREATE TABLE bus_alerts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_bus_alerts_id (id),
  UNIQUE KEY uq_bus_alerts (school_id, user_id, student_id),
  KEY ix_bus_alerts_student (school_id, student_id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Each message goes once per run, child and parent: NEAR (the bus is near the stop) or ON (got on). A
-- parent who turns it on later still hears it. Nothing about where the bus was is kept here
CREATE TABLE bus_alerts_sent (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  run_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  kind ENUM('NEAR','ON') NOT NULL,
  sent_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_bus_alerts_sent_id (id),
  UNIQUE KEY uq_bus_alerts_sent (school_id, run_id, student_id, kind, user_id),
  FOREIGN KEY (school_id, run_id) REFERENCES bus_runs (school_id, id),
  FOREIGN KEY (school_id, student_id) REFERENCES students (school_id, id),
  FOREIGN KEY (school_id, user_id) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
