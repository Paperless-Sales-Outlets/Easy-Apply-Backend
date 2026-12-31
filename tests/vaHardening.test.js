process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'va-hardening-test-secret-key';

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { protectCustomerOrStaff, isPhoneAuthorized } from '../middleware/customerAuthMiddleware.js';
import { issueDraftToken } from '../utils/draftToken.js';
import { formatColumnOrPath } from '../db/modelHelper.js';
import { errorHandler } from '../middleware/errorHandler.js';

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      return res;
    },
    setHeader(k, v) {
      res.headers[k] = v;
    },
  };
  return res;
}

test('protectCustomerOrStaff & isPhoneAuthorized', async (t) => {
  await t.test('rejects unauthenticated caller with 401 AUTH_REQUIRED', async () => {
    const req = { headers: {} };
    const res = createMockRes();
    let nextCalled = false;

    await protectCustomerOrStaff(req, res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body?.code, 'AUTH_REQUIRED');
  });

  await t.test('accepts valid x-draft-token and enforces phone ownership', async () => {
    const token = issueDraftToken('0771234567');
    const req = { headers: { 'x-draft-token': token } };
    const res = createMockRes();
    let nextCalled = false;

    await protectCustomerOrStaff(req, res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, true);
    assert.equal(req.verifiedPhone, '771234567');
    assert.equal(isPhoneAuthorized(req, '0771234567'), true);
    assert.equal(isPhoneAuthorized(req, '+94771234567'), true);
    assert.equal(isPhoneAuthorized(req, '0779999999'), false);
  });

  await t.test('rejects invalid x-draft-token with 401 TOKEN_EXPIRED', async () => {
    const req = { headers: { 'x-draft-token': 'invalid.jwt.token' } };
    const res = createMockRes();
    let nextCalled = false;

    await protectCustomerOrStaff(req, res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body?.code, 'TOKEN_EXPIRED');
  });
});

test('formatColumnOrPath SQL identifier hardening', () => {
  assert.equal(formatColumnOrPath('_id'), 'id');
  assert.equal(formatColumnOrPath('createdAt'), 'created_at');
  assert.equal(formatColumnOrPath('formData.mobileNumber'), "(form_data->>'mobileNumber')");
  assert.equal(formatColumnOrPath('identityDocuments.nicFront'), "(identity_documents->>'nicFront')");

  for (const badKey of [
    "formData.a') OR 1=1--",
    'users; DROP TABLE users--',
    'formData.bad"quote',
    'formData.nested.a;b',
  ]) {
    assert.throws(() => formatColumnOrPath(badKey), /Invalid query field identifier/);
  }
});

test('errorHandler maps PostgreSQL error codes and masks prod 500s', () => {
  const originalEnv = process.env.NODE_ENV;
  const origConsoleError = console.error;
  console.error = () => {};

  try {
    const r22 = createMockRes();
    errorHandler({ code: '22P02', message: 'invalid input syntax for type uuid' }, {}, r22, () => {});
    assert.equal(r22.statusCode, 400);
    assert.equal(r22.body.message, 'Invalid resource identifier format');

    const r23505 = createMockRes();
    errorHandler({ code: '23505', message: 'duplicate key value violates unique constraint' }, {}, r23505, () => {});
    assert.equal(r23505.statusCode, 409);
    assert.equal(r23505.body.message, 'A record with these details already exists');

    const r23503 = createMockRes();
    errorHandler({ code: '23503', message: 'foreign key violation' }, {}, r23503, () => {});
    assert.equal(r23503.statusCode, 400);
    assert.equal(r23503.body.message, 'Referenced record does not exist');

    process.env.NODE_ENV = 'production';
    const r500 = createMockRes();
    errorHandler(new Error('secret internal pg detail'), {}, r500, () => {});
    assert.equal(r500.statusCode, 500);
    assert.equal(r500.body.message, 'Internal server error');
  } finally {
    process.env.NODE_ENV = originalEnv;
    console.error = origConsoleError;
  }
});

test('rateLimitMiddleware returns 429 when limit exceeded', async () => {
  const prevFlag = process.env.ENABLE_RATE_LIMIT_IN_TEST;
  process.env.ENABLE_RATE_LIMIT_IN_TEST = 'true';
  try {
    const { otpLimiter } = await import('../middleware/rateLimitMiddleware.js');
    const testApp = express();
    testApp.use('/limited', otpLimiter, (_req, res) => res.json({ ok: true }));

    const server = await new Promise((resolve) => {
      const s = testApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address();

    try {
      let saw429 = false;
      for (let i = 0; i < 18; i++) {
        const resp = await fetch(`http://127.0.0.1:${port}/limited`);
        if (resp.status === 429) {
          const json = await resp.json();
          assert.equal(json.code, 'RATE_LIMITED');
          saw429 = true;
          break;
        }
      }
      assert.equal(saw429, true, 'Expected HTTP 429 RATE_LIMITED after exceeding otpLimiter max');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    if (prevFlag === undefined) delete process.env.ENABLE_RATE_LIMIT_IN_TEST;
    else process.env.ENABLE_RATE_LIMIT_IN_TEST = prevFlag;
  }
});
