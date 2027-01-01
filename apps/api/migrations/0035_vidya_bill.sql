-- Vidya's own bill to each school (docs/BILLING.md). `subscription_invoices` is there since 0001 and no
-- code has used it, so it is empty. It stays apart from the fees a school takes from its families. This
-- adds only what it lacks.

ALTER TABLE subscription_invoices
  -- The price for one student for the month, as it was when the bill was made
  ADD COLUMN price_per_student DECIMAL(12,2),
  ADD COLUMN made_by BIGINT UNSIGNED,
  -- The last time the school's admins were told of it
  ADD COLUMN sent_at DATETIME(3),
  ADD COLUMN sent_by BIGINT UNSIGNED,
  -- Paid outside the app, marked by hand: the day in India, and the cheque number or UTR
  ADD COLUMN paid_on DATE,
  ADD COLUMN paid_reference VARCHAR(80),
  ADD COLUMN marked_paid_by BIGINT UNSIGNED,
  -- One bill of each kind for a school and month
  ADD UNIQUE KEY uq_sub_invoices_period (school_id, kind, period_start),
  ADD FOREIGN KEY (made_by) REFERENCES super_admins (id),
  ADD FOREIGN KEY (sent_by) REFERENCES super_admins (id),
  ADD FOREIGN KEY (marked_paid_by) REFERENCES super_admins (id),
  ADD CHECK ((status = 'PAID') = (paid_on IS NOT NULL)),
  ADD CHECK (price_per_student IS NULL OR price_per_student >= 0);
