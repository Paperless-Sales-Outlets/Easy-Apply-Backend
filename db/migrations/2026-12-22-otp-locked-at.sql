-- Replaces otps.used_at with otps.locked_at.
--
-- used_at meant "when the code stopped being active", which was a different moment for
-- each status and hard to read. Each outcome now has its own, obvious date:
--   verified_at  when the correct code was entered   (status VERIFIED)
--   locked_at    when the 3rd wrong code was entered (status LOCKED)
--   expires_at   when the code stopped working       (status EXPIRED: no extra column needed)
--
-- Existing LOCKED rows keep their time: it is copied from used_at before used_at is dropped.
-- Do NOT edit 2026-12-21-otp-status-history.sql: it has already been applied.
-- Safe to run more than once.

ALTER TABLE otps ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'otps' AND column_name = 'used_at') THEN
    UPDATE otps SET locked_at = used_at WHERE status = 'LOCKED' AND locked_at IS NULL;
    ALTER TABLE otps DROP COLUMN used_at;
  END IF;
END $$;
