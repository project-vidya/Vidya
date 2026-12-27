-- A notification for a list of chosen people. Who they are is in notification_deliveries.
ALTER TABLE notifications
  MODIFY audience ENUM('SCHOOL','CLASS','SECTION','ROLE','USER','PEOPLE') NOT NULL;
