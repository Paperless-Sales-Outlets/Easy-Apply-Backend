/** A job may only go to active staff with My Jobs. The database is faked: nothing is read or written. */
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'appointment-test-secret';
process.env.DATABASE_URL = 'postgresql://unused:unused@127.0.0.1:1/unused';

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';

const APPOINTMENT_ID = '11111111-1111-4111-8111-111111111111';
const user = (digit, extra) => ({
  id: `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`,
  name: `User ${digit}`, role: 'Staff', permissions: [], is_active: true, ...extra,
});
const admin = user('2', { role: 'Admin' });
const technician = user('3', { permissions: ['technician'] });
const inactive = user('4', { permissions: ['technician'], is_active: false });
const noMyJobs = user('5', { permissions: ['forms'] });
const users = [admin, technician, inactive, noMyJobs];

describe('Technician check on appointments', () => {
  let server;
  let base;
  let writes = [];

  before(async () => {
    const db = await import('../config/db.js');
    const appointment = { id: APPOINTMENT_ID, status: 'scheduled', reference_number: 'REQ-TEST' };
    const fakeQuery = async (text, params = []) => {
      let rows = [];
      if (/^\s*(INSERT INTO|UPDATE) appointments/i.test(text)) {
        writes.push(text);
        rows = [appointment];
      } else if (/FROM appointments/i.test(text)) rows = [appointment];
      else if (/FROM applications/i.test(text)) rows = [];
      else if (/FROM users/i.test(text)) rows = users.filter((u) => params.includes(u.id));
      else if (/NOW\(\)/i.test(text)) rows = [{ now: new Date(), db: 'fake' }];
      else if (/^\s*INSERT/i.test(text)) rows = [{ id: APPOINTMENT_ID }];
      return { rows, rowCount: rows.length };
    };
    db.pool.query = fakeQuery;
    db.pool.connect = async () => ({ query: fakeQuery, release() {} });
    await db.default();

    const app = express();
    app.use(express.json());
    app.use('/appointments', (await import('../routes/admin/appointmentRoutes.js')).default);
    app.use((err, req, res, next) => res.status(res.statusCode >= 400 ? res.statusCode : 500).json({ message: err.message }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  beforeEach(() => { writes = []; });
  after(() => new Promise((resolve) => server.close(resolve)));

  const send = async (method, path, body) => {
    const token = jwt.sign({ id: admin.id, role: admin.role }, process.env.JWT_ACCESS_SECRET);
    const res = await fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.status;
  };
  const create = (technicianId) => send('POST', '/appointments', { scheduledAt: '2027-01-05T09:00:00.000Z', technicianId });
  const assign = (technicianId) => send('PATCH', `/appointments/${APPOINTMENT_ID}/assign`, { technicianId });

  for (const [name, request, ok] of [['creating', create, 201], ['assigning', assign, 200]]) {
    test(`${name}: an active technician is accepted`, async () => {
      assert.equal(await request(technician.id), ok);
      assert.equal(writes.length, 1);
    });

    test(`${name}: anyone else is refused and nothing is saved`, async () => {
      assert.equal(await request(inactive.id), 404);
      assert.equal(await request(noMyJobs.id), 400);
      assert.equal(await request('99999999-9999-4999-8999-999999999999'), 404);
      assert.equal(writes.length, 0);
    });
  }

  test('badly formed ids get a 400 and nothing is saved', async () => {
    assert.equal(await create('abc'), 400);
    assert.equal(await assign('abc'), 400);
    assert.equal(await send('PATCH', '/appointments/abc/assign', {}), 400);
    const booking = { scheduledAt: '2027-01-05T09:00:00.000Z' };
    assert.equal(await send('POST', '/appointments', { ...booking, applicationId: 'abc' }), 400);
    assert.equal(await send('POST', '/appointments', { ...booking, applicationId: APPOINTMENT_ID }), 404);
    const token = jwt.sign({ id: admin.id, role: admin.role }, process.env.JWT_ACCESS_SECRET);
    const list = await fetch(`${base}/appointments?technicianId=abc`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(list.status, 400);
    assert.equal(writes.length, 0);
  });

  test('creating without a technician still works', async () => {
    assert.equal(await create(undefined), 201);
  });
});
