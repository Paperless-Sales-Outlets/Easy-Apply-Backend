import express from 'express';
import {
  lookupCustomer,
  getCustomerProfile,
  updateCustomerProfile,
  syncCustomerOcr,
} from '../controllers/customerController.js';
import { protectCustomerOrStaff } from '../middleware/customerAuthMiddleware.js';

const router = express.Router();

// Require verified customer session (x-draft-token / customer JWT) or Staff/Admin JWT
router.use(protectCustomerOrStaff);

// @route   POST /api/customers/lookup
// @desc    Lookup customer details by telephone/mobile number in REAL database
// @access  Protected (Customer self / Staff)
router.post('/lookup', lookupCustomer);

// @route   GET /api/customers/profile
// @desc    Get customer profile details
// @access  Protected (Customer self / Staff)
router.get('/profile', getCustomerProfile);

// @route   PUT /api/customers/profile
// @desc    Update editable customer profile details
// @access  Protected (Customer self / Staff)
router.put('/profile', updateCustomerProfile);

// @route   POST /api/customers/sync-ocr
// @desc    Sync OCR-extracted KYC data directly to customer DB record
// @access  Protected (Customer self / Staff)
router.post('/sync-ocr', syncCustomerOcr);

export default router;
