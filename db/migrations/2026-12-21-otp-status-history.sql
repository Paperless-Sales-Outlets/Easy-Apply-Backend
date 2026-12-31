-- OTP history: rows in `otps` are no longer deleted. Each row keeps a status that
-- records how that OTP ended, so the table doubles as the OTP log.
--
--   ACTIVE    sent, waiting for the user (at most one per identifier + type)
--   VERIFIED  the user entered the correct code
--   EXPIRED   5 minutes passed without a correct code
--   LOCKED    3 wrong codes; the user is locked out (see otp_lockouts)
--
-- When a row stops being ACTIVE its code_hash is set to NULL: history never holds a code.
-- Safe to run more than once.

ALTER TABLE otps ADD COLUMN IF NOT EXISTS status      VARCHAR(20) NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE otps ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
ALTER TABLE otps ADD COLUMN IF NOT EXISTS used_at     TIMESTAMPTZ;
ALTER TABLE otps ALTER COLUMN code_hash DROP NOT NULL;

-- Rows that were already past their expiry when this ran are history, not live codes.
UPDATE otps
   SET status = 'EXPIRED', code_hash = NULL, used_at = expires_at
 WHERE status = 'ACTIVE' AND expires_at < NOW();

-- Fast lookup of the one live code for a phone/email.
CREATE INDEX IF NOT EXISTS idx_otps_active ON otps(identifier, type) WHERE status = 'ACTIVE';
-- Used by the history clean-up that deletes rows older than the retention period.
CREATE INDEX IF NOT EXISTS idx_otps_created_at ON otps(created_at);
