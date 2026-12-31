
import 'dotenv/config';
import dns from 'node:dns';
import express from 'express';

// Prefer IPv4 DNS resolution to prevent fetch/SMTP stalls on IPv6-broken networks
if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import path from 'path';
import fs from 'fs';

import connectDB, { isDbConnected, closeDB } from './config/db.js';
import { startKycAutoReviewScheduler } from './services/kycAutoReviewService.js';
import { startDraftExpiryScheduler } from './services/draftExpiryService.js';
import { startOtpCleanupScheduler } from './services/otpService.js';
import { startRefreshTokenCleanupScheduler } from './services/refreshTokenCleanupService.js';
import { startEmptyCartCleanupScheduler } from './services/cartCleanupService.js';

import applicationRoutes from './routes/applicationRoutes.js';
import adminApplicationRoutes from './routes/admin/applicationRoutes.js';
import adminFormsRoutes from './routes/admin/formsRoutes.js';
import adminKycRoutes from './routes/admin/kycRoutes.js';
import adminAnalyticsRoutes from './routes/admin/analyticsRoutes.js';
import adminAppointmentRoutes from './routes/admin/appointmentRoutes.js';
import adminUsersRoutes from './routes/admin/usersRoutes.js';
import adminRolesRoutes from './routes/admin/rolesRoutes.js';
import adminBranchesRoutes from './routes/admin/branchesRoutes.js';
import adminPrivilegesRoutes from './routes/admin/privilegesRoutes.js';
import adminAuditRoutes from './routes/admin/auditRoutes.js';
import adminBackupRoutes from './routes/admin/backupRoutes.js';
import adminDashboardStatsRoutes from './routes/admin/dashboardStatsRoutes.js';
import adminSalesOfficerRoutes from './routes/admin/salesOfficerRoutes.js';
import salesTrackingRoutes from './routes/salesTrackingRoutes.js';
import salesOfficerMeRoutes from './routes/salesOfficerMeRoutes.js';
import adminLeadRoutes from './routes/admin/leadRoutes.js';
import fieldAppointmentRoutes from './routes/field/fieldAppointmentRoutes.js';
import appointmentRoutes from './routes/appointmentRoutes.js';
import nicRoutes from './routes/nicRoutes.js';
import otpRoutes from './routes/otpRoutes.js';
import smsRoutes from './sms-gateway/sms.routes.js';
import { validateSmsConfigOnStartup } from './sms-gateway/config.js';
import authRoutes from './routes/authRoutes.js';
import paymentRoutes from './routes/paymentRoutes.js';
import productRoutes from './routes/productRoutes.js';
import cartRoutes from './routes/cartRoutes.js';
import customerRoutes from './routes/customerRoutes.js';
import fileRoutes from './routes/fileRoutes.js';

// New Connection Draft routes
import draftRoutes from './routes/draftRoutes.js';
import consentRoutes from './routes/consentRoutes.js';

// SLT Banner routes
import sltBannerRoutes from './routes/sltBannerRoutes.js';

// Email Template Preview routes
import emailPreviewRoutes from './routes/emailPreviewRoutes.js';

// OCR routes (PaddleOCR ONNX deep-learning engine)
import ocrRoutes from './routes/ocrRoutes.js';
import { getEngineMode } from './services/ocr/nicScanService.js';
import { getPaddleOcrInstance } from './services/ocr/paddleOcrService.js';

import { errorHandler, notFound } from './middleware/errorHandler.js';
import { maintenanceGate } from './services/backup/maintenance.js';
import { failInterruptedJobs } from './services/backup/backupRepository.js';
import { warnIfMultiInstance } from './services/backup/instanceGuard.js';
import { requestLogger, errorLogger } from './middleware/loggingMiddleware.js';
import {
  globalApiLimiter,
  otpLimiter,
  authLimiter,
  ocrLimiter,
} from './middleware/rateLimitMiddleware.js';

// Connect Database & startup hooks (skipped when imported by tests under NODE_ENV=test)
if (process.env.NODE_ENV !== 'test') {
  // The backup feature needs a single backend instance; say so loudly if that is not the case.
  warnIfMultiInstance();
  validateSmsConfigOnStartup();

  connectDB().then((connected) => {
    // Backup jobs left running by a previous process can never finish: mark them failed.
    if (connected) {
      failInterruptedJobs().catch((err) => console.warn('Backup job recovery skipped:', err.message));
    }
  });

  // Automated KYC review (set KYC_AUTO_REVIEW=off to disable)
  startKycAutoReviewScheduler();

  // Unfinished New Connection applications: hide them from the customer
  // after 30 days (kept in the database, marked expired). Checked hourly.
  startDraftExpiryScheduler();

  // Hourly removal of expired refresh tokens (set REFRESH_TOKEN_CLEANUP=off to disable)
  startRefreshTokenCleanupScheduler();

  // Removal of old empty carts every 6 hours (set CART_CLEANUP=off to disable)
  startEmptyCartCleanupScheduler();
}

// OTP history: every 10 minutes, mark abandoned codes EXPIRED, remove finished
// lockouts, and delete history older than OTP_HISTORY_DAYS (default 365).
startOtpCleanupScheduler();


const app = express();

// Behind nginx / a load balancer, set TRUST_PROXY (e.g. 1) so req.ip is the real client address in audit logs.
if (process.env.TRUST_PROXY) {
  app.set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
}

// Security Middleware
app.use(
  helmet({
    crossOriginResourcePolicy: {
      policy: 'cross-origin',
    },
  })
);

// Helper to extract protocol://host[:port] origin from any valid URL or string
function normalizeOrigin(val) {
  if (!val || typeof val !== 'string') return [];
  const trimmed = val.trim();
  if (!trimmed) return [];
  const results = [trimmed, trimmed.replace(/\/+$/, '')];
  try {
    const parsed = new URL(trimmed);
    if (parsed.origin && parsed.origin !== 'null') {
      results.push(parsed.origin);
    }
  } catch {
    // Not a standard URL
  }
  return results;
}

// Build an allowlist from FRONTEND_URL plus local dev origins.
// FRONTEND_URL may contain multiple comma-separated values, paths (e.g. /Paperlessbackup/), or trailing slashes.
const rawAllowedOrigins = [
  ...new Set(
    (process.env.FRONTEND_URL || '')
      .split(',')
      .flatMap((u) => normalizeOrigin(u))
      .filter(Boolean)
  ),
];

// Always permit localhost Vite dev servers in non-production
if (process.env.NODE_ENV !== 'production') {
  [
    'http://localhost:5173',
    'http://localhost:5174',
    'http://localhost:3000',
  ].forEach((devOrigin) => {
    if (!rawAllowedOrigins.includes(devOrigin)) {
      rawAllowedOrigins.push(devOrigin);
    }
  });
}

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow non-browser requests, exact matches, or normalized origin matches
      if (!origin) return callback(null, true);
      const normalizedIncoming = origin.replace(/\/+$/, '');
      if (
        rawAllowedOrigins.includes(origin) ||
        rawAllowedOrigins.includes(normalizedIncoming)
      ) {
        callback(null, true);
      } else {
        callback(
          new Error(`CORS: origin '${origin}' is not allowed`)
        );
      }
    },
    credentials: true,
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-session-id',
      'x-draft-token',
    ],
    methods: [
      'GET',
      'POST',
      'PUT',
      'PATCH',
      'DELETE',
      'OPTIONS',
    ],
    optionsSuccessStatus: 204,
  })
);

// Request Parsing
app.use(
  express.json({
    limit: '50mb',
  })
);

app.use(
  express.urlencoded({
    limit: '50mb',
    extended: true,
  })
);

// Upload Directory — only used as a LOCAL FALLBACK when MongoDB is offline.
// Files are normally stored in MongoDB GridFS and served via the protected
// /api/files/:id endpoint.
//
// This folder is intentionally in .gitignore.
const uploadsPath = path.join(process.cwd(), 'uploads');

if (!fs.existsSync(uploadsPath)) {
  fs.mkdirSync(uploadsPath, {
    recursive: true,
  });
}

// NOTE: We deliberately do NOT serve /uploads as a public static directory.
// Sensitive KYC documents must only be accessed by authenticated Admin/Staff
// via GET /api/files/:id which enforces authorization before streaming.

// While a backup restore replaces the database, answer other requests with 503.
app.use(maintenanceGate);

// Logging Middleware
app.use(requestLogger);

if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}

// Root Health Check
app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'SLTMobitel EasyApply API is active',
    version: '1.0.0',
  });
});

// API Health Check
app.get('/api/health', (req, res) => {
  res.status(200).json({
    success: true,
    dbConnected: isDbConnected(),
    dbEngine: 'PostgreSQL',
    environment: process.env.NODE_ENV,
  });
});

// =====================================
// API Routes
// =====================================
app.use('/api', globalApiLimiter);

// SLT Banner Routes
app.use('/api/slt-banners', sltBannerRoutes);

// ConsentHub consent catalog
app.use('/api/consents', consentRoutes);

// OTP Routes
app.use('/api/otp', otpLimiter, otpRoutes);

// Isolated SMS Gateway Routes
app.use('/api/sms', otpLimiter, smsRoutes);

// Authentication Routes
app.use('/api/auth', authLimiter, authRoutes);

// Application Routes
app.use('/api/applications', applicationRoutes);

// Admin Application Routes
app.use(
  '/api/admin/applications',
  adminApplicationRoutes
);

// Admin Forms Routes
app.use('/api/admin/forms', adminFormsRoutes);

// Admin KYC Routes
app.use('/api/admin/kyc', adminKycRoutes);

// Admin Analytics Routes
app.use(
  '/api/admin/analytics',
  adminAnalyticsRoutes
);

// Admin Appointment Routes
app.use(
  '/api/admin/appointments',
  adminAppointmentRoutes
);

// Admin User Management
app.use('/api/admin/users', adminUsersRoutes);

// Admin Role Management
app.use('/api/admin/roles', adminRolesRoutes);

// Admin Branches (regions, provinces, RTOs, teleshops)
app.use('/api/admin/branches', adminBranchesRoutes);

// Admin Privilege Management
app.use(
  '/api/admin/privileges',
  adminPrivilegesRoutes
);

// Admin Audit Logs
app.use('/api/admin/audit-logs', adminAuditRoutes);

// Backup Dashboard (admin only)
app.use('/api/admin/backups', adminBackupRoutes);

// Admin Dashboard / Forms summary figures (optional ?startDate=&endDate=)
app.use('/api/admin/dashboard-stats', adminDashboardStatsRoutes);

// Admin Sales Officers Management (supports /api/v1 and /api)
app.use('/api/v1/admin/sales-officers', adminSalesOfficerRoutes);
app.use('/api/admin/sales-officers', adminSalesOfficerRoutes);

// Public Sales Tracking (supports /api/v1 and /api)
app.use('/api/v1/sales-tracking', salesTrackingRoutes);
app.use('/api/sales-tracking', salesTrackingRoutes);

// Sales Officer Self-Service (supports /api/v1 and /api)
app.use('/api/v1/sales-officer', salesOfficerMeRoutes);
app.use('/api/sales-officer', salesOfficerMeRoutes);

// Admin Lead Management
app.use(
  '/api/admin/leads',
  adminLeadRoutes
);

// Field Appointment Routes
app.use(
  '/api/field/appointments',
  fieldAppointmentRoutes
);

// Customer Appointment Routes
app.use('/api/appointments', appointmentRoutes);

// NIC Verification Routes
app.use('/api/nic', ocrLimiter, nicRoutes);

// Payment Routes
app.use('/api/payment', paymentRoutes);

// Product Routes
app.use('/api/products', productRoutes);

// Cart Routes
app.use('/api/cart', cartRoutes);

// Customer Routes
app.use('/api/customers', customerRoutes);

// Protected file-serving — streams KYC documents stored in MongoDB GridFS.
// Requires Admin or Staff JWT authentication.
app.use('/api/files', fileRoutes);

// Saved progress on New Connection applications
app.use('/api/drafts', draftRoutes);

// OCR Routes (Gemini primary, local PaddleOCR fallback)
app.use('/api/ocr', ocrLimiter, ocrRoutes);

// Email Template Previewer (Interactive Dev/Review Endpoint — disabled in production by default)
if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_EMAIL_PREVIEW === 'true') {
  app.use('/api/email-preview', emailPreviewRoutes);
}

// =====================================
// Error Handling
// =====================================

// Handle OPTIONS requests before 404 handler.
// CORS middleware above already handles valid preflight requests.
// No additional wildcard OPTIONS route is required.

// 404 Handler
app.use(notFound);

// Error Logging
app.use(errorLogger);

// Global Error Handler
app.use(errorHandler);

// =====================================
// Server Start
// =====================================

// Port 5050 avoids potential macOS port 5000 conflicts.
const PORT = process.env.PORT || 5050;

let server = null;
if (process.env.NODE_ENV !== 'test') {
  server = app.listen(
    PORT,
    '0.0.0.0',
    () => {
      console.log(
        `Server running in ${process.env.NODE_ENV || 'development'
        } mode on port ${PORT}`
      );
    }
  );

  // Load the local OCR model now (unless Gemini-only) so the first NIC scan isn't slow
  // and a missing model download shows up in the logs at startup, not mid-request.
  if (getEngineMode() !== 'gemini') {
    getPaddleOcrInstance().catch((err) =>
      console.error('[PaddleOCR] Warm-up failed; NIC scans will retry on demand:', err.message)
    );
  }

  // Handle Unhandled Promise Rejections
  process.on('unhandledRejection', (err) => {
    console.log(
      `Unhandled Rejection Error: ${err.message}`
    );

    server.close(() => process.exit(1));
  });

  // Graceful shutdown for PM2 / container restarts (drains HTTP requests & closes DB pool)
  let shuttingDown = false;
  const gracefulShutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\nReceived ${signal}. Draining HTTP connections and closing DB pool...`);

    const forceTimer = setTimeout(() => {
      console.error('Graceful shutdown timed out after 10s; forcing exit.');
      process.exit(1);
    }, 10000);
    if (typeof forceTimer.unref === 'function') forceTimer.unref();

    const finish = async () => {
      await closeDB();
      console.log('Clean shutdown complete.');
      process.exit(0);
    };

    if (server) {
      server.close(() => {
        finish().catch(() => process.exit(1));
      });
    } else {
      finish().catch(() => process.exit(1));
    }
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

export { app, server };
export default app;
