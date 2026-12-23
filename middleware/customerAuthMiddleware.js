import jwt from 'jsonwebtoken';
import { findAccountById } from './authMiddleware.js';
import { verifyDraftToken, normalizeDraftPhone } from '../utils/draftToken.js';

/**
 * Authenticates either:
 *  1. Staff / Admin / Customer JWT in `Authorization: Bearer <token>`
 *  2. OTP-verified customer session in `x-draft-token`
 *
 * Sets:
 *  - `req.isStaff = true` for active non-Customer staff/admin roles
 *  - `req.verifiedPhone` (9-digit national number) for authenticated customers
 */
export const protectCustomerOrStaff = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.split(' ')[1];
    if (token) {
      try {
        const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
        const account = await findAccountById(decoded.id, decoded.role);
        if (account && account.isActive !== false) {
          req.user = account;
          const isCustomer = String(account.role || '').toLowerCase() === 'customer';
          if (isCustomer) {
            req.customer = account;
            const norm = normalizeDraftPhone(account.phone);
            if (norm.length === 9) req.verifiedPhone = norm;
          } else {
            req.isStaff = true;
          }
          return next();
        }
      } catch {
        // Fall through to check x-draft-token if Bearer token expired/invalid
      }
    }
  }

  const draftHeader = req.headers['x-draft-token'];
  if (draftHeader) {
    try {
      const phone = verifyDraftToken(draftHeader);
      req.draftPhone = phone;
      req.verifiedPhone = phone;
      return next();
    } catch {
      return res.status(401).json({
        success: false,
        code: 'TOKEN_EXPIRED',
        message: 'Your verification session has expired. Please sign in again.',
      });
    }
  }

  return res.status(401).json({
    success: false,
    code: 'AUTH_REQUIRED',
    message: 'Authentication required to access customer records.',
  });
};

/**
 * Helper to verify a requested phone number matches the authenticated customer's
 * verified 9-digit phone (always true for Staff/Admin).
 */
export const isPhoneAuthorized = (req, targetPhone) => {
  if (req.isStaff) return true;
  if (!req.verifiedPhone) return false;
  const target9 = normalizeDraftPhone(targetPhone);
  return target9.length === 9 && target9 === req.verifiedPhone;
};
