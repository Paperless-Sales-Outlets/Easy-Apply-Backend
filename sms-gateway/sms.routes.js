import express from 'express';
import { sendSms } from './smsClient.js';
import { protect, authorize } from '../middleware/authMiddleware.js';

const router = express.Router();

const prodAdminGuard = (req, res, next) => {
  if (process.env.NODE_ENV === 'production') {
    return protect(req, res, (err) => {
      if (err) return next(err);
      return authorize('Admin')(req, res, next);
    });
  }
  return next();
};

/**
 * Send an SMS directly via SMSGate (dev/test open, production Admin-protected).
 */
router.post('/send', prodAdminGuard, async (req, res) => {
  const { phone, message, simNumber } = req.body || {};

  if (!phone || !message) {
    return res.status(400).json({
      success: false,
      error: 'Both "phone" and "message" are required.',
    });
  }

  try {
    const result = await sendSms({ phone, message, simNumber });
    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    const status =
      err.statusCode && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 502;

    return res.status(status).json({
      success: false,
      error: err.message,
      details: err.details || null,
    });
  }
});

export default router;
