-- A child can ride a trip before the school has put its stops on the map
ALTER TABLE bus_students
  MODIFY stop_id BIGINT UNSIGNED NULL,
  ADD FOREIGN KEY (school_id, trip_id) REFERENCES bus_trips (school_id, id);

-- Only shown on a map, never calculated with
ALTER TABLE bus_runs
  MODIFY last_lat DOUBLE,
  MODIFY last_lng DOUBLE;
