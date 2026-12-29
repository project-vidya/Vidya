-- Modules in two levels: groups such as LMS, and the parts in them. A name in `plan_features`,
-- `school_features` and `school_hidden_features` is now a whole group or one part. The list stands in
-- `modules.rs`. Nobody loses anything: an old name becomes the names of what was in it.

-- NOTICES gives up the calendar, LEARNING becomes two parts. FEES keeps its name and is now a group.
-- BUSES was all there was about buses, so it becomes the whole group and also gets what comes later
INSERT INTO plan_features (plan_id, feature)
  SELECT f.plan_id, m.part FROM plan_features f
  JOIN (SELECT 'TIMETABLE' AS part UNION ALL SELECT 'ASSIGNMENTS') m WHERE f.feature = 'LEARNING';
INSERT INTO school_features (school_id, feature, is_enabled, ends_on, reason, set_by, set_at)
  SELECT f.school_id, m.part, f.is_enabled, f.ends_on, f.reason, f.set_by, f.set_at FROM school_features f
  JOIN (SELECT 'LEARNING' AS old, 'TIMETABLE' AS part UNION ALL SELECT 'LEARNING', 'ASSIGNMENTS'
        UNION ALL SELECT 'NOTICES', 'CALENDAR') m ON m.old = f.feature;
INSERT INTO school_hidden_features (school_id, feature, hidden_by, hidden_at)
  SELECT f.school_id, m.part, f.hidden_by, f.hidden_at FROM school_hidden_features f
  JOIN (SELECT 'LEARNING' AS old, 'TIMETABLE' AS part UNION ALL SELECT 'LEARNING', 'ASSIGNMENTS'
        UNION ALL SELECT 'NOTICES', 'CALENDAR') m ON m.old = f.feature;
UPDATE plan_features SET feature = 'TRANSPORT' WHERE feature = 'BUSES';
UPDATE school_features SET feature = 'TRANSPORT' WHERE feature = 'BUSES';
UPDATE school_hidden_features SET feature = 'TRANSPORT' WHERE feature = 'BUSES';

-- Attendance and notices are in every plan now, so no plan names them
DELETE FROM plan_features WHERE feature IN ('LEARNING', 'NOTICES', 'ATTENDANCE');
DELETE FROM school_features WHERE feature = 'LEARNING';
DELETE FROM school_hidden_features WHERE feature = 'LEARNING';

-- A plan with every part of LMS has the whole group
INSERT INTO plan_features (plan_id, feature)
  SELECT plan_id, 'LMS' FROM plan_features
  WHERE feature IN ('TIMETABLE', 'ASSIGNMENTS', 'EXAMS', 'STUDY') GROUP BY plan_id HAVING COUNT(*) = 4;
DELETE part FROM plan_features part JOIN plan_features whole ON whole.plan_id = part.plan_id AND whole.feature = 'LMS'
  WHERE part.feature IN ('TIMETABLE', 'ASSIGNMENTS', 'EXAMS', 'STUDY');
