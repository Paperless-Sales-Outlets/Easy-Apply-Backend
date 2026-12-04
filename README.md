# SLTMobitel EasyApply Backend

Backend API service for the **SLTMobitel EasyApply** paperless customer onboarding and staff administration portal, built with **Node.js**, **Express**, **PostgreSQL (Supabase)**, and **S3-compatible Object Storage**.

---

## ❖ Prerequisites

* **Node.js** `>= 20.0.0`
* **PostgreSQL** `16+` (Supabase Cloud or local PostgreSQL instance)
* **Object Storage** (Supabase Storage S3 protocol, MinIO, or AWS S3) for encrypted KYC document storage
* **Optional**: Google Gemini API key (for primary NIC OCR) and SMTP credentials (for email OTP & application notifications)

---

## ❖ Setup Instructions

### 1. Install Dependencies
Run inside the `Easy-Apply-Backend` directory:
```bash
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and update the values for your environment:
```env
PORT=5050
NODE_ENV=development

# PostgreSQL / Supabase Connection
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/paperlessoutlet
DATABASE_SSL=false

# JWT Authentication
JWT_ACCESS_SECRET=your_access_secret_key_here
JWT_REFRESH_SECRET=your_refresh_secret_key_here
JWT_ACCESS_EXPIRY=15m
JWT_REFRESH_EXPIRY=7d

# CORS & WebAuthn Origins
FRONTEND_URL=http://localhost:5173
WEBAUTHN_RP_NAME="SLTMobitel EasyApply Admin"
WEBAUTHN_RP_ID=localhost
WEBAUTHN_ORIGIN=http://localhost:5173

# Document Encryption (64 hex chars / 32 bytes for AES-256-GCM)
DOCUMENT_ENCRYPTION_KEY=your_64_character_hex_encryption_key_here
```
See [.env.example](.env.example) for full configuration options (Supabase Storage S3 keys, PayHere sandbox, Product Hub, ConsentHub, Gemini OCR, SMTP, and Backup & Restore).

### 3. Initialize & Verify PostgreSQL Schema
Apply `db/schema.sql` and seed initial data:
```bash
npm run db:setup
```
Verify PostgreSQL tables and Supabase Storage connectivity:
```bash
npm run db:verify
```

### 4. Start Server
Development mode (auto-reload via `nodemon`):
```bash
npm run dev
```
Production mode:
```bash
npm start
```
The API server starts on `http://localhost:5050` (or the configured `PORT`).

---

## ❖ Core Modules & API Routes

* **Customer Auth, OTP & Drafts**: `/api/auth`, `/api/otp`, `/api/drafts`, `/api/customers`
* **Applications, Cart & Products**: `/api/applications`, `/api/cart`, `/api/products`, `/api/slt-banners`
* **Appointments, Payments & Consents**: `/api/appointments`, `/api/payments`, `/api/consents`
* **Encrypted File Streaming**: `/api/files` (AES-256-GCM envelope encryption/decryption via `services/encryptionService.js` and `services/storageService.js`)
* **NIC OCR**: `/api/ocr`, `/api/nic`
* **Staff / Admin Portal & Passkeys**: `/api/passkeys`, `/api/admin/dashboard-stats`, `/api/admin/applications`, `/api/admin/kyc`, `/api/admin/appointments`, `/api/admin/users`, `/api/admin/roles`, `/api/admin/privileges`, `/api/admin/branches`, `/api/admin/leads`, `/api/admin/sales-officers`, `/api/admin/analytics`, `/api/admin/audit-logs`, `/api/admin/backups`, `/api/field/appointments`

---

## ❖ Audit Logs

Successful authentication, user-management, KYC, application/request, form, comment, and appointment actions are stored in the `audit_logs` PostgreSQL table. Administrators can retrieve them with:

```text
GET /api/admin/audit-logs?page=1&limit=25&search=REQ-1024&action=STATUS_UPDATE&module=Application&from=2026-01-01&to=2026-01-31
```

The endpoint requires an administrator Bearer token. `search`, `action`, `module`, `from`/`startDate`, and `to`/`endDate` are optional; results are sorted newest first and include pagination metadata.

---

## ❖ NIC OCR

`POST /api/ocr/scan-nic` (and `/api/nic/scan`) go through `services/ocr/nicScanService.js`. Set `NIC_OCR_ENGINE` in `.env`:

| Value | Behaviour |
|---|---|
| `auto` (default) | Gemini Vision first; if it fails or reads no NIC number, the local PaddleOCR model runs |
| `local` | Local model only. Gemini is never called and no image leaves the server |
| `gemini` | Gemini only |

The response includes `engine` and, when the fallback ran, `fallbackReason`. The local model (`services/ocr/paddleOcrService.js`, PP-OCRv6 small on ONNX Runtime) is loaded at server start and downloaded once on first run (needs internet, then cached in `~/.cache/ppu-paddle-ocr`).

### Measuring OCR Accuracy
```bash
npm run ocr:eval -- <samples-dir> [--gemini]
```
`<samples-dir>` holds `<name>.front.jpg`, `<name>.back.jpg` and `<name>.json` (expected `nicNumber`, `fullName`, `dob`, `gender`, `address`) per card. Keep real NIC images outside git (`ocr-eval/` is git-ignored).

---

## ❖ Testing & Utility Scripts

```bash
# Run unit & security tests
npm test

# Generate & preview HTML email templates
npm run preview-emails

# Run backup unit & integration tests (see docs/BACKUP_AND_RESTORE.md)
npm run test:backup
```
