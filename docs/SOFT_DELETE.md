# Soft delete

Deleting something in the admin portal **hides** it; the row stays in PostgreSQL
with `deleted_at` set to the time of deletion. `deleted_at IS NULL` means live.

## Which tables

| Table | Hidden by | Notes |
|---|---|---|
| `users` | Admin → Users → delete | Also hides the user's `passkeys` and `sales_officer_qrs` (QR set inactive) |
| `staff_roles`, `privileges` | Admin → Roles / Privileges | Still blocked while in use (counts only live rows) |
| `regions`, `provinces`, `rtos`, `teleshops` | Admin → Branches | Still blocked while the entry has live children |
| `backups` | Admin → Backups | The stored backup **file is still removed**; only the DB record is kept |
| `passkeys` | Staff removes own passkey | |
| `new_connection_drafts` | Customer discards draft | Photo files are kept in storage |

Carts (`cart_items`) are working state rewritten on every save and are unchanged.
Token / OTP / challenge cleanup (`otps`, `refresh_tokens`, `passkey_challenges`, ...) is housekeeping and still deletes.

## How it works in code
- `db/modelHelper.js` lists `SOFT_DELETE_TABLES` and adds `deleted_at IS NULL` to every
  query it builds for them (`find`, `findOne`, `findById`, counts, distinct).
- Models' delete methods (`findByIdAndDelete`, `deleteOne`) run `UPDATE ... SET deleted_at = NOW()`.
- Raw SQL (branches, backups, drafts startup job) has the filter written in by hand.
- Unique rules (email, employee number, role name, branch name, ...) are now
  **partial unique indexes** `WHERE deleted_at IS NULL`, so a hidden row never blocks a new one.
  Code using `ON CONFLICT` on those columns must add `WHERE deleted_at IS NULL`.

## Migration
`db/migrations/2026-12-09-soft-delete.sql` (idempotent, changes no data). Run it once per database:

```powershell
psql "$env:DATABASE_URL" -f db/migrations/2026-12-09-soft-delete.sql
```

or paste it into the Supabase SQL editor. `db/schema.sql` already contains the same
columns for fresh installs. **Restoring an old backup brings back the old schema, so
re-run the migration afterwards.**

## Restore a deleted record
```sql
-- find it
SELECT id, name, deleted_at FROM users WHERE deleted_at IS NOT NULL;
-- bring it back
UPDATE users SET deleted_at = NULL WHERE id = '<id>';
-- a user's passkeys / QR code were hidden with them
UPDATE passkeys SET deleted_at = NULL WHERE user_id = '<id>';
UPDATE sales_officer_qrs SET deleted_at = NULL, is_active = TRUE WHERE officer_id = '<id>';
```
Same pattern for the other tables. Restoring fails with a "duplicate key" error if a live
row has taken the same email / name since; rename one of them first.
A restored backup record has no file any more (it was removed at delete time).

## Testing by hand
1. Run the migration. 2. Delete a user/role/privilege/branch in the portal.
3. It disappears from the list and the API; `SELECT deleted_at FROM <table> WHERE id = ...` shows a timestamp.
4. A deleted user can no longer log in; creating a new user with the same email works.
