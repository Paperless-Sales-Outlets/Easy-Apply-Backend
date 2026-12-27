-- Add explicit payment tracking columns to appointments so paymentStatus
-- does not have to be inferred from appointment.status.
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS payment_status VARCHAR(50) DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS payment_details JSONB DEFAULT '{}'::jsonb;
