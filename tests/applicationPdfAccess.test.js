/** Who may download an application PDF. The database is faked: nothing is read or written. */
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'pdf-access-test-secret';
process.env.DATABASE_URL = 'postgresql://unused:unused@127.0.0.1:1/unused';

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';

const APP_ID = '11111111-1111-4111-8111-111111111111';
const REF = 'REQ-PDF-TEST';
const application = {
  id: APP_ID,
  reference_number: REF,
  phone: '0771234567',
  service_type: 'new-connection',
  form_data: {},
  created_at: new Date('2026-01-01'),
};
const staff = (id, role, permissions) => ({ id, role, permissions, is_active: true, name: role });
const users = [
  staff('22222222-2222-4222-8222-222222222222', 'Admin', []),
  staff('33333333-3333-4333-8333-333333333333', 'Staff', ['forms']),
  staff('44444444-4444-4444-8444-444444444444', 'Staff', ['kyc']),
  staff('55555555-5555-4555-8555-555555555555', 'Staff', ['leads']),
];

describe('Application PDF access', () => {
  let server;
  let base;
  let issueDraftToken;

  before(async () => {
    const db = await import('../config/db.js');
    const fakeQuery = async (text, params = []) => {
      const rows = /FROM applications/i.test(text)
        ? [application].filter((a) => [a.id, a.reference_number].includes(params[0]))
        : /FROM users/i.test(text)
          ? users.filter((u) => params.includes(u.id))
          : /NOW\(\)/i.test(text)
            ? [{ now: new Date(), db: 'fake' }]
            : [];
      return { rows, rowCount: rows.length };
    };
    db.pool.query = fakeQuery;
    db.pool.connect = async () => ({ query: fakeQuery, release() {} });
    await db.default();

    ({ issueDraftToken } = await import('../utils/draftToken.js'));
    const app = express();
    app.use('/applications', (await import('../routes/applicationRoutes.js')).default);
    app.use('/admin/applications', (await import('../routes/admin/applicationRoutes.js')).default);
    app.use((err, req, res, next) => res.status(res.statusCode >= 400 ? res.statusCode : 500).json({ message: err.message }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  const get = async (path, headers = {}) => {
    const res = await fetch(base + path, { headers });
    const body = Buffer.from(await res.arrayBuffer());
    return { status: res.status, isPdf: body.subarray(0, 5).toString() === '%PDF-' };
  };
  const bearer = (id, role) => ({ Authorization: `Bearer ${jwt.sign({ id, role }, process.env.JWT_ACCESS_SECRET)}` });
  const asPhone = (phone) => ({ 'x-draft-token': issueDraftToken(phone) });

  test('the public route refuses a request with no verified number', async () => {
    assert.equal((await get(`/applications/by-ref/${REF}/pdf`)).status, 401);
    assert.equal((await get(`/applications/by-ref/${REF}/pdf`, { 'x-draft-token': 'junk' })).status, 401);
    // A login token alone is not proof of a phone number.
    assert.equal((await get(`/applications/by-ref/${REF}/pdf`, bearer(users[0].id, 'Admin'))).status, 401);
  });

  test('the owner gets the PDF, however the number is written', async () => {
    const res = await get(`/applications/by-ref/${REF}/pdf`, asPhone('+94771234567'));
    assert.deepEqual(res, { status: 200, isPdf: true });
  });

  test('another number gets the same answer as a missing application', async () => {
    assert.equal((await get(`/applications/by-ref/${REF}/pdf`, asPhone('0779999999'))).status, 404);
    assert.equal((await get('/applications/by-ref/REQ-NOPE/pdf', asPhone('0771234567'))).status, 404);
  });

  test('the by-id public route is gone', async () => {
    assert.equal((await get(`/applications/${APP_ID}/pdf`, asPhone('0771234567'))).status, 404);
  });

  test('a token in the address is not accepted', async () => {
    const { Authorization } = bearer(users[0].id, 'Admin');
    const token = Authorization.split(' ')[1];
    assert.equal((await get(`/admin/applications/${APP_ID}/pdf?token=${token}`)).status, 401);
  });

  test('the staff route needs sign-in and the forms or kyc privilege', async () => {
    const path = `/admin/applications/${APP_ID}/pdf`;
    assert.equal((await get(path)).status, 401);
    assert.equal((await get(path, asPhone('0771234567'))).status, 401);
    assert.equal((await get(path, bearer(users[3].id, 'Staff'))).status, 403);
    for (const user of users.slice(0, 3)) {
      assert.deepEqual(await get(path, bearer(user.id, user.role)), { status: 200, isPdf: true });
    }
  });
});
