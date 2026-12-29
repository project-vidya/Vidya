-- Payroll. All money is in rupees with two places.

-- The rates of the law, the same for every school. The platform owner adds a row when they change, and the
-- newest one that has begun holds for a month. So an old month is never worked out with new rates
CREATE TABLE payroll_rules (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind ENUM('WAGE','PF','ESI','TAX','GRATUITY','CUTS') NOT NULL,
  from_month DATE NOT NULL,                                   -- always the 1st
  value JSON NOT NULL,                                        -- each kind has its own shape, see pay.rs
  source VARCHAR(300) NOT NULL,                               -- where it is written
  checked_on DATE NOT NULL,
  created_by BIGINT UNSIGNED,                                 -- NULL = came with this file
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_payroll_rules (kind, from_month),
  FOREIGN KEY (created_by) REFERENCES super_admins (id),
  CHECK (DAY(from_month) = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO payroll_rules (kind, from_month, value, source, checked_on) VALUES
  ('WAGE', '2025-12-01', '{"max_excluded": 50}',
   'Code on Wages 2019, section 2(y); FAQ of the Ministry of Labour, 25/10/2026', '2026-12-29'),
  ('PF', '2026-10-01', '{"ceiling": 25000, "employee": 12, "employer": 12, "pension": 8.33, "insurance": 0.5, "admin": 0.5, "admin_min": 500}',
   'S.O. 5109(E), 17/09/2026', '2026-12-29'),
  ('ESI', '2026-04-01', '{"ceiling": 21000, "employee": 0.75, "employer": 3.25, "free_up_to_daily": 176}',
   'esic.gov.in/contribution; FAQ of the Ministry of Labour, December 2026', '2026-12-29'),
  ('TAX', '2026-04-01', '{"standard": 75000, "slabs": [{"up_to": 400000, "percent": 0}, {"up_to": 800000, "percent": 5}, {"up_to": 1200000, "percent": 10}, {"up_to": 1600000, "percent": 15}, {"up_to": 2000000, "percent": 20}, {"up_to": 2400000, "percent": 25}, {"up_to": null, "percent": 30}], "rebate_max": 60000, "rebate_up_to": 1200000, "surcharge": [{"above": 5000000, "percent": 10}, {"above": 10000000, "percent": 15}, {"above": 20000000, "percent": 25}], "cess": 4}',
   'Income-tax Act 2025, section 202; Budget 2026', '2026-12-29'),
  ('GRATUITY', '2025-12-01', '{"days": 15, "month_days": 26, "years": 5, "max": 2000000}',
   'Code on Social Security 2020; FAQ, 25/10/2026', '2026-12-29'),
  ('CUTS', '2025-12-01', '{"max": 50}',
   'Code on Wages 2019, section 18(3)', '2026-12-29');

-- What a school has to do with. No row: nothing of it
CREATE TABLE payroll_settings (
  school_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  pf BOOLEAN NOT NULL,
  esi BOOLEAN NOT NULL,
  pt JSON NOT NULL,                                           -- professional tax of the state: [{from, monthly, february}]
  welfare JSON,                                               -- labour welfare fund: {percent, max, employer_times}
  FOREIGN KEY (school_id) REFERENCES schools (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- What somebody earns in a whole month, from a month on. The newest one that has begun counts
CREATE TABLE salaries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  from_month DATE NOT NULL,                                   -- always the 1st
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_salaries_id (id),
  UNIQUE KEY uq_salaries_month (school_id, user_id, from_month),
  FOREIGN KEY (school_id, user_id) REFERENCES staff_members (school_id, user_id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id),
  CHECK (DAY(from_month) = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE salary_parts (
  school_id BIGINT UNSIGNED NOT NULL,
  salary_id BIGINT UNSIGNED NOT NULL,
  position TINYINT UNSIGNED NOT NULL,
  name VARCHAR(40) NOT NULL,
  kind ENUM('BASIC','DA','HRA','CONVEYANCE','OTHER') NOT NULL,
  monthly DECIMAL(12,2) NOT NULL,
  PRIMARY KEY (school_id, salary_id, position),
  FOREIGN KEY (school_id, salary_id) REFERENCES salaries (school_id, id),
  CHECK (monthly >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- How somebody is paid. No row: as the values here say
CREATE TABLE pay_details (
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  paid_here BOOLEAN NOT NULL DEFAULT TRUE,                    -- FALSE = is not paid through Vidya
  pf_member BOOLEAN NOT NULL DEFAULT TRUE,
  pf_full_wage BOOLEAN NOT NULL DEFAULT FALSE,                -- also on wages above the ceiling
  pf_pension BOOLEAN NOT NULL DEFAULT TRUE,
  esi ENUM('AUTO','NEVER') NOT NULL DEFAULT 'AUTO',
  esi_kept_until DATE,                                        -- had ESI before Vidya, and keeps it until then
  tax ENUM('AUTO','FIXED') NOT NULL DEFAULT 'AUTO',
  tax_fixed DECIMAL(12,2),                                    -- every month, only with FIXED
  uan_enc VARBINARY(64),                                      -- number at the PF office, sealed with DATA_KEY
  esi_no_enc VARBINARY(64),
  before_year DATE,                                           -- 1 April of the tax year in which the next two were earned and cut:
  before_taxable DECIMAL(12,2),                               -- before Vidya, or at another employer
  before_tax DECIMAL(12,2),
  PRIMARY KEY (school_id, user_id),
  FOREIGN KEY (school_id, user_id) REFERENCES staff_members (school_id, user_id),
  CHECK ((tax = 'FIXED') = (tax_fixed IS NOT NULL)),
  CHECK ((before_year IS NULL) = (before_taxable IS NULL) AND (before_year IS NULL) = (before_tax IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- One pay run: a month with everybody, or the final settlement of one person who leaves. While a month is
-- open it has no row and is worked out fresh each time
CREATE TABLE payroll_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  kind ENUM('MONTH','FINAL') NOT NULL,
  month DATE NOT NULL,                                        -- always the 1st. Of a final one: the month of the last day
  user_id BIGINT UNSIGNED,                                    -- only of a final one
  status ENUM('CHECKED','APPROVED') NOT NULL,
  version CHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, -- stands for everything that was worked out
  rules JSON NOT NULL,                                        -- the ids of the payroll_rules that were used
  checked_by BIGINT UNSIGNED NOT NULL,
  checked_at DATETIME(3) NOT NULL,
  approved_by BIGINT UNSIGNED,
  approved_at DATETIME(3),
  whose BIGINT UNSIGNED GENERATED ALWAYS AS (IFNULL(user_id, 0)) STORED,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_payroll_runs_id (id),
  UNIQUE KEY uq_payroll_runs_one (school_id, month, kind, whose),
  FOREIGN KEY (school_id, user_id) REFERENCES staff_members (school_id, user_id),
  FOREIGN KEY (school_id, checked_by) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, approved_by) REFERENCES users (school_id, id),
  CHECK (DAY(month) = 1),
  CHECK ((kind = 'FINAL') = (user_id IS NOT NULL)),
  CHECK ((status = 'APPROVED') = (approved_by IS NOT NULL) AND (status = 'APPROVED') = (approved_at IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE payslips (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  run_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  month DATE NOT NULL,                                        -- of the run
  about JSON NOT NULL,                                        -- name, staff ID, job title and dates as they were
  slip JSON NOT NULL,                                         -- the whole payslip, see `Slip` in pay.rs
  gross DECIMAL(12,2) NOT NULL,                               -- these stand in the slip too, for sums over many
  taxable DECIMAL(12,2) NOT NULL,
  tax DECIMAL(12,2) NOT NULL,
  net DECIMAL(12,2) NOT NULL,
  has_esi BOOLEAN NOT NULL,
  paid_on DATE,
  paid_how ENUM('BANK','CASH','CHEQUE'),
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_payslips_id (id),
  UNIQUE KEY uq_payslips_one (school_id, run_id, user_id),
  KEY ix_payslips_person (school_id, user_id, month),
  KEY ix_payslips_month (school_id, month),
  FOREIGN KEY (school_id, run_id) REFERENCES payroll_runs (school_id, id),
  FOREIGN KEY (school_id, user_id) REFERENCES staff_members (school_id, user_id),
  CHECK ((paid_on IS NULL) = (paid_how IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Days of an approved month that no payslip has, because the joining date or the last day changed later. The
-- office has settled them by itself. `days` is all of them: when there are more later, the rest is told again
CREATE TABLE pay_by_hand (
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  month DATE NOT NULL,                                        -- always the 1st
  days TINYINT UNSIGNED NOT NULL,
  note VARCHAR(200) NOT NULL,                                 -- how it was settled
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (school_id, user_id, month),
  FOREIGN KEY (school_id, user_id) REFERENCES staff_members (school_id, user_id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id),
  CHECK (DAY(month) = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Something for one person in one month only, such as a bonus
CREATE TABLE pay_extras (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  month DATE NOT NULL,                                        -- always the 1st
  kind ENUM('BONUS','OVERTIME','ENCASHMENT','OTHER_ADD','ARREARS','GRATUITY','NOTICE_ADD','OTHER_CUT','NOTICE_CUT') NOT NULL,
  name VARCHAR(60) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  payslip_id BIGINT UNSIGNED,                                 -- the approved payslip that has it, so that it counts once
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_pay_extras_id (id),
  KEY ix_pay_extras_month (school_id, month, user_id),
  FOREIGN KEY (school_id, user_id) REFERENCES staff_members (school_id, user_id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id),
  FOREIGN KEY (school_id, payslip_id) REFERENCES payslips (school_id, id),
  CHECK (DAY(month) = 1),
  CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- An advance or a loan from the school, cut from the pay in monthly parts
CREATE TABLE advances (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  given_on DATE NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  monthly DECIMAL(12,2) NOT NULL,
  first_month DATE NOT NULL,                                  -- the first one in which something is cut, always the 1st
  note VARCHAR(200),
  created_by BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_advances_id (id),
  KEY ix_advances_person (school_id, user_id),
  FOREIGN KEY (school_id, user_id) REFERENCES staff_members (school_id, user_id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id),
  CHECK (DAY(first_month) = 1),
  CHECK (amount > 0 AND monthly > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Given back in cash
CREATE TABLE advance_returns (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  school_id BIGINT UNSIGNED NOT NULL,
  advance_id BIGINT UNSIGNED NOT NULL,
  on_date DATE NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  note VARCHAR(200),
  created_by BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (school_id, id),
  UNIQUE KEY uq_advance_returns_id (id),
  KEY ix_advance_returns (school_id, advance_id),
  FOREIGN KEY (school_id, advance_id) REFERENCES advances (school_id, id),
  FOREIGN KEY (school_id, created_by) REFERENCES users (school_id, id),
  CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Cut from the pay. Only of approved runs: they are written with the approval and go when it is taken back
CREATE TABLE advance_cuts (
  school_id BIGINT UNSIGNED NOT NULL,
  payslip_id BIGINT UNSIGNED NOT NULL,
  advance_id BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  PRIMARY KEY (school_id, payslip_id, advance_id),
  FOREIGN KEY (school_id, payslip_id) REFERENCES payslips (school_id, id),
  FOREIGN KEY (school_id, advance_id) REFERENCES advances (school_id, id),
  CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
