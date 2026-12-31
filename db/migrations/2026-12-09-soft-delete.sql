-- Migration: soft delete
-- Deleting in the admin portal now only HIDES a row: it sets deleted_at instead
-- of running DELETE. Safe to run more than once. It adds columns and swaps some
-- unique rules for "unique among live rows" ones; it never changes or removes data.

-- 1. The soft-delete column (NULL = live, a timestamp = hidden from the UI)
ALTER TABLE users                 ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL;
ALTER TABLE staff_roles           ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL;
ALTER TABLE privileges            ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL;
ALTER TABLE regions               ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL;
ALTER TABLE provinces             ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL;
ALTER TABLE rtos                  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL;
ALTER TABLE teleshops             ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL;
ALTER TABLE backups               ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL;
-- Children of users, hidden together with their user
ALTER TABLE passkeys              ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL;
ALTER TABLE sales_officer_qrs     ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL;
-- Customer drafts
ALTER TABLE new_connection_drafts ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL;

-- 2. Unique rules must only apply to live rows, otherwise a hidden user would
--    still block creating a new user with the same email (and so on).
--    Single-column UNIQUE constraints are replaced by partial unique indexes.
DO $$
DECLARE
    rule RECORD;
BEGIN
    FOR rule IN
        SELECT c.conrelid::regclass AS tbl, c.conname, a.attname AS col
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
        WHERE c.contype = 'u'
          AND array_length(c.conkey, 1) = 1
          AND (
                (c.conrelid = 'users'::regclass AND a.attname IN ('email', 'phone', 'nic', 'employee_number'))
             OR (c.conrelid = 'staff_roles'::regclass AND a.attname = 'name')
             OR (c.conrelid = 'privileges'::regclass AND a.attname = 'key')
             OR (c.conrelid = 'sales_officer_qrs'::regclass AND a.attname IN ('employee_number', 'tracking_token'))
          )
    LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', rule.tbl, rule.conname);
        EXECUTE format(
            'CREATE UNIQUE INDEX IF NOT EXISTS %I ON %s (%I) WHERE deleted_at IS NULL',
            'uq_' || replace(rule.tbl::text, '"', '') || '_' || rule.col || '_live', rule.tbl, rule.col
        );
    END LOOP;
END $$;

-- Make sure the live-only rules exist even if a constraint had a different shape
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_live            ON users (email)            WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_phone_live            ON users (phone)            WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_nic_live              ON users (nic)              WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_employee_number_live  ON users (employee_number)  WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_roles_name_live       ON staff_roles (name)       WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_privileges_key_live         ON privileges (key)         WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_officer_qrs_employee_number_live ON sales_officer_qrs (employee_number) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_officer_qrs_tracking_token_live  ON sales_officer_qrs (tracking_token)  WHERE deleted_at IS NULL;

-- Branch names are unique (case-insensitive) among live entries only
DROP INDEX IF EXISTS uq_regions_name;
DROP INDEX IF EXISTS uq_provinces_name;
DROP INDEX IF EXISTS uq_rtos_name;
DROP INDEX IF EXISTS uq_teleshops_name;
CREATE UNIQUE INDEX IF NOT EXISTS uq_regions_name   ON regions   (LOWER(name)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_provinces_name ON provinces (LOWER(name)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_rtos_name      ON rtos      (LOWER(name)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_teleshops_name ON teleshops (LOWER(name)) WHERE deleted_at IS NULL;

-- One active draft per phone: a hidden draft must not block a new one
DROP INDEX IF EXISTS idx_draft_phone_active_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_draft_phone_active_unique
    ON new_connection_drafts(phone)
    WHERE status = 'active' AND deleted_at IS NULL;
