-- Modules by plan. The list of modules stands in `modules.rs`; these tables say which plan has which
-- of them, and what the platform owner or the school has changed for one school.

-- Plans were never used by the program. Should somebody have written some in by hand: names become
-- unique below, and "Everything" is the name of the plan every school starts with
UPDATE plans p JOIN plans q ON q.name = p.name AND q.id < p.id
  SET p.name = CONCAT(LEFT(p.name, 50), ' (', p.id, ')');
UPDATE plans SET name = CONCAT(name, ' (', id, ')') WHERE name = 'Everything';

-- Prices are not decided yet, so they may stay empty
ALTER TABLE plans
  MODIFY pricing ENUM('PER_STUDENT','FLAT') NULL,
  MODIFY cycle ENUM('MONTHLY','YEARLY') NULL,
  MODIFY price DECIMAL(12,2) NULL,
  ADD includes_all BOOLEAN NOT NULL DEFAULT FALSE,            -- every module, also those of later versions
  ADD only_includes_all TINYINT GENERATED ALWAYS AS (IF(includes_all, 1, NULL)) STORED,
  ADD UNIQUE KEY uq_plans_name (name),
  ADD UNIQUE KEY uq_plans_includes_all (only_includes_all);   -- there is one such plan

ALTER TABLE subscriptions
  MODIFY price DECIMAL(12,2) NULL,                            -- NULL = nothing agreed yet
  MODIFY period_end DATE NULL;                                -- NULL = no end

CREATE TABLE plan_features (
  plan_id BIGINT UNSIGNED NOT NULL,
  feature VARCHAR(40) CHARACTER SET ascii NOT NULL,
  PRIMARY KEY (plan_id, feature),
  FOREIGN KEY (plan_id) REFERENCES plans (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- The owner gives one school a module outside its plan, or takes one away. While it holds, it goes
-- before the plan.
ALTER TABLE school_features
  ADD ends_on DATE,                                           -- the last day it holds, NULL = no end
  ADD reason VARCHAR(300),
  ADD set_by BIGINT UNSIGNED,
  ADD set_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  ADD FOREIGN KEY (set_by) REFERENCES super_admins (id);

-- What a school has but does not want to see
CREATE TABLE school_hidden_features (
  school_id BIGINT UNSIGNED NOT NULL,
  feature VARCHAR(40) CHARACTER SET ascii NOT NULL,
  hidden_by BIGINT UNSIGNED NOT NULL,
  hidden_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, feature),
  FOREIGN KEY (school_id) REFERENCES schools (id),
  FOREIGN KEY (school_id, hidden_by) REFERENCES users (school_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Nobody loses anything. A plan that was there keeps every module, and every school without one gets
-- "Everything", from today in India
INSERT INTO plan_features (plan_id, feature)
  SELECT p.id, m.feature FROM plans p
  JOIN (SELECT 'NOTICES' AS feature UNION ALL SELECT 'ATTENDANCE' UNION ALL SELECT 'LEARNING' UNION ALL SELECT 'EXAMS'
        UNION ALL SELECT 'BUSES' UNION ALL SELECT 'FEES' UNION ALL SELECT 'STUDY') m;
INSERT INTO plans (name, includes_all) VALUES ('Everything', TRUE);
INSERT INTO subscriptions (school_id, plan_id, status, period_start)
  SELECT s.id, p.id, 'ACTIVE', DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE)
  FROM schools s
  JOIN plans p ON p.includes_all
  LEFT JOIN subscriptions old ON old.school_id = s.id
  WHERE old.school_id IS NULL;
