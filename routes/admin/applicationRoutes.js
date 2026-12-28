import express from 'express';
import {
  getAdminApplications,
  getApplicationDocuments,
  updateApplicationStatus,
  updateOfficeFields,
  downloadAdminApplicationPdf,
} from '../../controllers/admin/applicationController.js';
import { protect, requirePrivilege } from '../../middleware/authMiddleware.js';
import { requireDb } from '../../middleware/dbMiddleware.js';
import { validateUpdateApplicationStatus, validateOfficeFields } from '../../middleware/validationMiddleware.js';
import { requireValidId, rejectInvalidDates } from '../../middleware/adminParamsMiddleware.js';
import { requireOwnApplication } from '../../middleware/officerScope.js';

const router = express.Router();

// Get paginated, filterable application list
router.use(requireDb);
router.use(protect);
// Privileges differ per route, so ids and dates are checked after each route's privilege.
const validId = requireValidId('Application');
// A Sales Officer reaches only their own customers' applications.
const own = requireOwnApplication;

router.get('/', requirePrivilege('dashboard', 'forms'), rejectInvalidDates, getAdminApplications);

// One application's images and other form data, for the Forms detail popup
router.get('/:id/documents', requirePrivilege('forms'), validId, own, getApplicationDocuments);

// Update application status (approve / reject / flag / pending) + staff notes
router.patch('/:id/status', requirePrivilege('forms'), validId, own, validateUpdateApplicationStatus, updateApplicationStatus);

// Update office fields (CR Number, Amount Paid, Staff Signature, Appointment Date)
router.patch('/:id/office-fields', requirePrivilege('forms'), validId, own, validateOfficeFields, updateOfficeFields);

// Download or view official digitally signed customer application PDF
router.get('/:id/pdf', requirePrivilege('forms', 'kyc'), validId, own, downloadAdminApplicationPdf);

export default router;
