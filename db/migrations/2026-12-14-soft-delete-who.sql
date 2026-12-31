-- Migration: soft delete - who deleted it, and a readable status.
-- Builds on 2026-12-09-soft-delete.sql (which added deleted_at = WHEN it was deleted).
-- Adds three columns to every soft-delete table. Safe to run more than once;
-- it changes no existing data.
--
--   deleted_by       UUID of the person who deleted it (NULL for customers/system)
--   deleted_by_name  their name at that moment (so it stays readable even if
--                    that account is deleted later)
--   record_status    'available' or 'deleted'. Calculated by PostgreSQL from
--                    deleted_at, so it can never disagree with it. Read-only.

DO $$
DECLARE
    t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'users', 'staff_roles', 'privileges',
        'regions', 'provinces', 'rtos', 'teleshops',
        'backups', 'passkeys', 'sales_officer_qrs', 'new_connection_drafts'
    ]
    LOOP
        EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS deleted_by UUID NULL', t);
        EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS deleted_by_name VARCHAR(255) NULL', t);
        EXECUTE format(
            'ALTER TABLE %I ADD COLUMN IF NOT EXISTS record_status TEXT GENERATED ALWAYS AS '
            || '(CASE WHEN deleted_at IS NULL THEN ''available'' ELSE ''deleted'' END) STORED',
            t
        );
    END LOOP;
END $$;
