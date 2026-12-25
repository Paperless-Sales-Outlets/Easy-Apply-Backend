/** Every place that sets a staff password applies the same rule. The database is faked. */
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'password-test-secret';
process.env.DATABASE_URL = 'postgresql://unused:unused@127.0.0.1:1/unused';

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';

const admin = { id: '22222222-2222-4222-8222-222222222222', name: 'Admin', role: 'Admin', permissions: [], is_active: true };
const staff = { id: '33333333-3333-4333-8333-333333333333', name: 'Staff', role: 'Staff', permissions: [], is_active: true, email: 'staff@slt.lk' };

describe('Staff password rule', () => {
  let server;
  let base;
  let writes = [];

  before(async () => {
    const db = await import('../config/db.js');
    const fakeQuery = async (text, params = []) => {
      let rows = [];
      if (/^\s*(INSERT INTO|UPDATE) users/i.test(text)) {
        writes.push(text);
        rows = [staff];
      } else if (/FROM users/i.test(text)) rows = [admin, staff].filter((u) => params.includes(u.id));
      else if (/FROM staff_roles/i.test(text)) rows = [{ id: staff.id, name: 'Staff', permissions: [] }];
      else if (/NOW\(\)/i.test(text)) rows = [{ now: new Date(), db: 'fake' }];
      return { rows, rowCount: rows.length };
    };
    db.pool.query = fakeQuery;
    db.pool.connect = async () => ({ query: fakeQuery, release() {} });
    await db.default();

    const app = express();
    app.use(express.json());
    app.use('/users', (await import('../routes/admin/usersRoutes.js')).default);
    app.use('/sales-officers', (await import('../routes/admin/salesOfficerRoutes.js')).default);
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
    return { status: res.status, message: (await res.json()).message };
  };

  const person = { name: 'New Person', email: 'new@slt.lk', employeeNumber: '123456' };
  const requests = {
    'creating a user': (password) => send('POST', '/users', { ...person, role: 'Staff', password }),
    'editing a user': (password) => send('PATCH', `/users/${staff.id}`, { password }),
    'creating a sales officer': (password) => send('POST', '/sales-officers', { ...person, password }),
  };

  for (const [name, request] of Object.entries(requests)) {
    test(`${name}: a short password or one with spaces is refused`, async () => {
      for (const password of ['abc12', 'abc 123', ' abc123']) {
        assert.deepEqual(await request(password), {
          status: 400,
          message: 'Password must be at least 6 characters and contain no spaces',
        });
      }
      assert.equal(writes.length, 0);
    });
  }

  test('a valid password is still saved', async () => {
    assert.equal((await requests['creating a user']('abc123')).status, 201);
    assert.equal((await requests['editing a user']('abc123')).status, 200);
    assert.equal(writes.length, 2);
  });
});
