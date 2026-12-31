import express from 'express';

import {
  createApplication,
  checkApplicationStatus,
  getApplicationsByPhone,
  checkLoopAvailability,
  downloadCustomerApplicationPdf,
} from '../controllers/applicationController.js';

import {
  validateApplicationSubmission,
  validatePublicStatusCheck,
  parseMultipartFormData,
} from '../middleware/validationMiddleware.js';

import { handleFileUploads } from '../middleware/uploadMiddleware.js';
import { protectCustomerOrStaff } from '../middleware/customerAuthMiddleware.js';


const router = express.Router();


// Public route for checking application status
router.get(
  '/check-status',
  validatePublicStatusCheck,
  checkApplicationStatus
);


// Protected route for listing a verified phone number's application history
router.get(
  '/by-phone',
  protectCustomerOrStaff,
  getApplicationsByPhone
);


// Public endpoint for checking service loop availability
router.post(
  '/check-loop',
  checkLoopAvailability
);


// Protected endpoint for downloading or viewing official digitally signed customer application PDF
router.get(
  '/by-ref/:ref/pdf',
  protectCustomerOrStaff,
  downloadCustomerApplicationPdf
);

router.get(
  '/:id/pdf',
  protectCustomerOrStaff,
  downloadCustomerApplicationPdf
);


// Protected endpoint for submitting applications
// Supports:
// - multipart/form-data
// - document uploads
// - digital signature
// - JSON formData payload
router.post(
  '/',
  protectCustomerOrStaff,
  handleFileUploads,
  parseMultipartFormData,
  validateApplicationSubmission,
  createApplication
);


export default router;