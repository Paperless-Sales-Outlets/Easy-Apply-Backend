import express from 'express';
import {
  createPayHerePayment,
  handlePayHereNotify,
  getOrderByOrderId,
} from '../controllers/paymentController.js';
import { validatePaymentCreate } from '../middleware/validationMiddleware.js';
import { protectCustomerOrStaff } from '../middleware/customerAuthMiddleware.js';

const router = express.Router();

// PayHere Sandbox Payment API Endpoints
router.post('/create', protectCustomerOrStaff, validatePaymentCreate, createPayHerePayment);
router.post('/notify', handlePayHereNotify);
router.get('/order/:orderId', protectCustomerOrStaff, getOrderByOrderId);

export default router;

