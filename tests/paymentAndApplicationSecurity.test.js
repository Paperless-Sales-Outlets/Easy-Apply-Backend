process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'payment-app-security-test-secret';
process.env.PAYHERE_MERCHANT_ID = process.env.PAYHERE_MERCHANT_ID || '1211149';
process.env.PAYHERE_MERCHANT_SECRET = process.env.PAYHERE_MERCHANT_SECRET || 'test-merchant-secret';

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import applicationRoutes from '../routes/applicationRoutes.js';
import paymentRoutes from '../routes/paymentRoutes.js';
import { errorHandler } from '../middleware/errorHandler.js';
import { issueDraftToken } from '../utils/draftToken.js';
import { AppointmentInstance } from '../models/Appointment.js';

function startTestServer() {
  const app = express();
  app.use(express.json());
  app.use('/api/applications', applicationRoutes);
  app.use('/api/payment', paymentRoutes);
  app.use(errorHandler);
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test('Application & Payment routes require JWT / draft token authentication', async (t) => {
  const { server, baseUrl } = await startTestServer();
  t.after(() => server.close());

  await t.test('POST /api/applications rejects unauthenticated request with 401', async () => {
    const res = await fetch(`${baseUrl}/api/applications`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceType: 'new-connection',
        phone: '0771234567',
        formData: { mobileNumber: '0771234567', fullName: 'Test User' },
      }),
    });
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.code, 'AUTH_REQUIRED');
  });

  await t.test('POST /api/applications rejects mismatched phone number with 403', async () => {
    const token = issueDraftToken('0771234567');
    const res = await fetch(`${baseUrl}/api/applications`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-draft-token': token,
      },
      body: JSON.stringify({
        serviceType: 'new-connection',
        phone: '0779999999',
        formData: { mobileNumber: '0779999999', fullName: 'Other User' },
      }),
    });
    assert.equal(res.status, 403);
  });

  await t.test('POST /api/payment/create rejects unauthenticated request with 401', async () => {
    const res = await fetch(`${baseUrl}/api/payment/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: 'ORD-123', amount: 2500 }),
    });
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.code, 'AUTH_REQUIRED');
  });

  await t.test('POST /api/payment/create succeeds with valid x-draft-token and returns PayHere hash', async () => {
    const token = issueDraftToken('0771234567');
    const res = await fetch(`${baseUrl}/api/payment/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-draft-token': token,
      },
      body: JSON.stringify({ orderId: 'ORD-123', amount: 2500, currency: 'LKR' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.orderId, 'ORD-123');
    assert.equal(body.amount, '2500.00');
    assert.ok(body.hash);
  });

  await t.test('GET /api/payment/order/:orderId rejects unauthenticated request with 401', async () => {
    const res = await fetch(`${baseUrl}/api/payment/order/ORD-123`);
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.code, 'AUTH_REQUIRED');
  });

  await t.test('GET /api/payment/order/:orderId succeeds with valid x-draft-token', async () => {
    const token = issueDraftToken('0771234567');
    const res = await fetch(`${baseUrl}/api/payment/order/ORD-123`, {
      headers: { 'x-draft-token': token },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.referenceNumber, 'ORD-123');
  });
});

test('AppointmentInstance defaults paymentStatus to pending instead of inferring from status', () => {
  const scheduledUnpaid = new AppointmentInstance({ status: 'scheduled' });
  assert.equal(scheduledUnpaid.paymentStatus, 'pending');

  const scheduledPaid = new AppointmentInstance({ status: 'scheduled', payment_status: 'paid' });
  assert.equal(scheduledPaid.paymentStatus, 'paid');
});
