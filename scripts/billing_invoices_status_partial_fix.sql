-- Allow 'Partial' and 'Voided' statuses on public.billing_invoices
ALTER TABLE public.billing_invoices
  DROP CONSTRAINT IF EXISTS billing_invoices_status_check;

ALTER TABLE public.billing_invoices
  ADD CONSTRAINT billing_invoices_status_check
  CHECK (status IN ('Outstanding', 'Partial', 'Paid', 'Overdue', 'Voided'));
