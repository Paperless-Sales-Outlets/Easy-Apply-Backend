# Password security and credential rotation

For the authorised administrator. Nothing here is run automatically, and no current value is written in this file.

## Password rule

Applies when a password is set (new account or change), never at sign-in:
at least 10 characters (72 bytes at most), upper and lower case, a number and a symbol, no spaces,
no common words or sequences, and not containing the email name or employee number.
Passwords are stored only as bcrypt hashes.

## Local demo accounts

`npm run db:setup` creates `admin@slt.lk` and `so@slt.lk` only when all of these are true:
`NODE_ENV=development`, `ALLOW_DEFAULT_SEEDING=true`, and `DATABASE_URL` points at your own machine.
Set your own `SEED_DEFAULT_PASSWORD` in `.env`. Do not tunnel a hosted database to localhost while seeding is allowed.

On the hosted server check that `NODE_ENV=production` is set and `ALLOW_DEFAULT_SEEDING` is absent.

## Credentials to rotate

### Hosted accounts that had a published default password

`admin@slt.lk` and `so@slt.lk`. The old values remain in git history, so changing the code does not protect them.

### Secrets present in the tracked files

| Variable | Where it appears | How to rotate |
|---|---|---|
| `JWT_ACCESS_SECRET` | `.env.example`, a test file | New random value (below) |
| `JWT_REFRESH_SECRET` | `.env.example` | New random value (below) |
| `PAYHERE_MERCHANT_SECRET` | `scratch/testPayHere.js` | Regenerate in the PayHere merchant portal |
| `PRODUCT_HUB_PASSWORD` | fallback in `services/productService.js` | Ask the SLT Product Hub owner |

### Secrets present in git history only

The database password inside `MONGO_URI`, and `OPENAI_ROUTER_TOKEN`. Rotate them if those services are still in use.

These were matched against a developer `.env`. Compare with the hosted server's `.env`; rotate anything that is the same.

## Procedure

Do this in a quiet period. Keep new values in a password manager, never in chat, tickets or git.

### 1. Account passwords

The User Management screen only saves accounts with an `@slt.com.lk` email, so use the API for the two accounts above.
This PowerShell asks for every password without echoing it or keeping it in history:

```powershell
$base = Read-Host 'API base URL (https://...)'
function Read-Secret($prompt) {
  $s = Read-Host $prompt -AsSecureString
  [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
}
$login = @{ email = Read-Host 'Your admin email'; password = Read-Secret 'Your admin password' } | ConvertTo-Json
$token = (Invoke-RestMethod "$base/api/auth/login" -Method Post -ContentType 'application/json' -Body $login).accessToken
$headers = @{ Authorization = "Bearer $token" }

$users = (Invoke-RestMethod "$base/api/admin/users" -Headers $headers).users
$target = $users | Where-Object email -eq (Read-Host 'Email of the account to rotate')
$body = @{ password = Read-Secret 'New password' } | ConvertTo-Json
Invoke-RestMethod "$base/api/admin/users/$($target.id)" -Method Patch -Headers $headers -ContentType 'application/json' -Body $body | Select-Object success
Remove-Variable login, body, token, headers
```

Rotate the other account first and your own last. A change ends that account's refresh sessions;
an access token already issued lasts until it expires. Deactivate `so@slt.lk` instead if it is only a demo account.

### 2. JWT secrets

Generate one value for each variable:

```
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Put them in the hosted `.env` and restart with `pm2 restart easy-apply-backend-backup --update-env`.
Everyone is signed out and must sign in again.

### 3. PayHere and Product Hub

Change the value at the provider, update the hosted `.env`, restart, then test a payment and the product list.

## One-off check for misuse

Until this change, public registration accepted a `role`. Run this read-only query on the hosted database:

```sql
SELECT id, role, created_at FROM customers WHERE role IS DISTINCT FROM 'Customer';
```

Any row with a staff role such as `Admin` should be treated as a possible break-in. Review the audit log, and
do not delete rows without the owner's approval.
