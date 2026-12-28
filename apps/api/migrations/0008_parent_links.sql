-- Which child a message to a parent is about. When the link between the two ends, the message goes too.
ALTER TABLE notifications
  ADD COLUMN about_student_id BIGINT UNSIGNED NULL AFTER user_id,
  ADD FOREIGN KEY (school_id, about_student_id) REFERENCES students (school_id, id);

-- Messages about a new phone from before this column name the child only in their text, and names are
-- not unique: they would stay with a parent whose link ends. So they are deleted, and with them who
-- got them. They came with 0007, which goes live together with this file, so they are hours old at most
DELETE d FROM notification_deliveries d
  JOIN notifications n ON n.school_id = d.school_id AND n.id = d.notification_id
  WHERE n.kind = 'new_phone';
DELETE FROM notifications WHERE kind = 'new_phone';

-- A login that the office has blocked stays blocked when a child comes. One that was blocked because
-- the last child left opens again.
ALTER TABLE users ADD COLUMN blocked_by_hand BOOLEAN NOT NULL DEFAULT FALSE AFTER is_active;
-- Logins that are blocked already: by hand, unless it is explained by the student who left, or by a
-- child who left when no other child is at the school and the parent does not work here
UPDATE users u SET u.blocked_by_hand = TRUE
WHERE NOT u.is_active
  AND NOT EXISTS (SELECT 1 FROM students s
    WHERE s.school_id = u.school_id AND s.user_id = u.id AND s.status <> 'ACTIVE')
  AND NOT (
    EXISTS (SELECT 1 FROM guardians g
      JOIN student_guardians l ON l.school_id = g.school_id AND l.guardian_id = g.id
      JOIN students s ON s.school_id = l.school_id AND s.id = l.student_id
      WHERE g.school_id = u.school_id AND g.user_id = u.id AND s.status <> 'ACTIVE')
    AND NOT EXISTS (SELECT 1 FROM guardians g
      JOIN student_guardians l ON l.school_id = g.school_id AND l.guardian_id = g.id
      JOIN students s ON s.school_id = l.school_id AND s.id = l.student_id
      WHERE g.school_id = u.school_id AND g.user_id = u.id AND s.status = 'ACTIVE')
    AND NOT EXISTS (SELECT 1 FROM user_roles r
      WHERE r.school_id = u.school_id AND r.user_id = u.id AND r.role NOT IN ('PARENT', 'STUDENT')));
