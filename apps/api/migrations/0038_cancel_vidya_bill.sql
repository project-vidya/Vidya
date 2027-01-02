-- Cancelling one of Vidya's own bills (docs/BILLING.md). A cancelled bill stays as it was, with
-- `status` VOID, who cancelled it, when and why. It no longer holds its month: a new bill for the
-- same school and month can be made, with a number of its own.

ALTER TABLE subscription_invoices
  ADD COLUMN cancelled_at DATETIME(3),
  ADD COLUMN cancelled_by BIGINT UNSIGNED,
  ADD COLUMN cancel_reason VARCHAR(200),
  -- The month of a bill that counts: empty once it is cancelled
  ADD COLUMN live_period DATE AS (IF(status = 'VOID', NULL, period_start)) STORED,
  ADD FOREIGN KEY (cancelled_by) REFERENCES super_admins (id),
  ADD CHECK ((status = 'VOID') = (cancelled_at IS NOT NULL));

-- One bill that counts of each kind for a school and month, however many were cancelled
ALTER TABLE subscription_invoices
  ADD UNIQUE KEY uq_sub_invoices_live (school_id, kind, live_period),
  DROP INDEX uq_sub_invoices_period;
