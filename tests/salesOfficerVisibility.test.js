/** A Sales Officer sees only their own customers in the admin pages. The database is faked. */
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'visibility-test-secret';
process.env.DATABASE_URL = 'postgresql://unused:unused@127.0.0.1:1/unused';

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';

const APP_ID = '11111111-1111-4111-8111-111111111111';
const PERMISSIONS = ['dashboard', 'forms', 'analytics', 'kyc'];
const user = (digit, role, employeeNumber) => ({
  id: `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`,
  name: role, role, permissions: PERMISSIONS, is_active: true, employee_number: employeeNumber,
});
const officer = user('2', 'Sales Officer', '111111');
const unnumbered = user('3', 'Sales Officer', null);
const staff = user('4', 'Staff', '222222');

describe('Sales Officer visibility', () => {
  let server;
  let base;
  let queries = [];
  let ownsApplication = false;

  before(async () => {
    const db = await import('../config/db.js');
    const fakeQuery = async (text, params = []) => {
      let rows = [];
      if (/FROM users/i.test(text)) rows = [officer, unnumbered, staff].filter((u) => params.includes(u.id));
      else if (/FROM applications|UPDATE applications/i.test(text)) {
        queries.push({ text, params });
        if (/COUNT\(\*\)/i.test(text) && !/GROUP BY/i.test(text)) rows = [{ count: ownsApplication ? 1 : 0 }];
        else if (/WHERE/i.test(text) && params.includes(APP_ID)) rows = [{ id: APP_ID, form_data: { nameFull: 'A' } }];
      } else if (/NOW\(\)/i.test(text)) rows = [{ now: new Date(), db: 'fake' }];
      return { rows, rowCount: rows.length };
    };
    db.pool.query = fakeQuery;
    db.pool.connect = async () => ({ query: fakeQuery, release() {} });
    await db.default();

    const app = express();
    app.use(express.json());
    for (const [path, file] of [
      ['/applications', 'applicationRoutes'], ['/forms', 'formsRoutes'],
      ['/dashboard-stats', 'dashboardStatsRoutes'], ['/analytics', 'analyticsRoutes'],
    ]) app.use(path, (await import(`../routes/admin/${file}.js`)).default);
    app.use((err, req, res, next) => res.status(res.statusCode >= 400 ? res.statusCode : 500).json({ message: err.message }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  beforeEach(() => { queries = []; ownsApplication = false; });
  after(() => new Promise((resolve) => server.close(resolve)));

  const call = async (account, path, method = 'GET', body) => {
    const token = jwt.sign({ id: account.id, role: account.role }, process.env.JWT_ACCESS_SECRET);
    const res = await fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const limitedTo = (account) => ({ text, params }) => /sales_officer_id/.test(text) && params.includes(account.id);

  test("the officer's list and count are limited to their own customers, also when searching", async () => {
    for (const path of ['/applications', '/applications?search=abc&salesOfficerEmployeeNumber=999999']) {
      queries = [];
      assert.equal((await call(officer, path)).status, 200);
      assert.ok(queries.length >= 2);
      assert.ok(queries.every(limitedTo(officer)), path);
    }
  });

  test('an officer with no employee number does not match untagged applications', async () => {
    assert.equal((await call(unnumbered, '/applications')).status, 200);
    assert.ok(queries.every(limitedTo(unnumbered)));
    assert.ok(queries.every(({ text }) => !/sales_officer_employee_number IS NULL|sales_officer_employee_number = /i.test(text.split('WHERE')[1] || '')));
  });

  test('other staff still see everything', async () => {
    assert.equal((await call(staff, '/applications')).status, 200);
    assert.ok(queries.every(({ params }) => !params.includes(staff.id)));
  });

  test("someone else's application cannot be opened, changed or downloaded", async () => {
    for (const [method, path, body] of [
      ['GET', `/applications/${APP_ID}/documents`],
      ['GET', `/applications/${APP_ID}/pdf`],
      ['PATCH', `/applications/${APP_ID}/status`, { status: 'pending', notes: 'x' }],
      ['PATCH', `/applications/${APP_ID}/office-fields`, { crNumber: 'CR1' }],
    ]) {
      queries = [];
      assert.equal((await call(officer, path, method, body)).status, 404, path);
      assert.ok(queries.every(({ text }) => !/^\s*UPDATE/i.test(text)), path);
    }
  });

  test('their own application opens', async () => {
    ownsApplication = true;
    assert.equal((await call(officer, `/applications/${APP_ID}/documents`)).status, 200);
  });

  test('Reports and the legacy forms list are refused', async () => {
    for (const path of ['/analytics', '/analytics/reports', '/analytics/reports/applications', '/forms']) {
      assert.equal((await call(officer, path)).status, 403, path);
    }
    assert.equal(queries.length, 0);
  });

  test('dashboard figures hold only the counts for their own customers', async () => {
    const res = await call(officer, '/dashboard-stats?include=dashboard');
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.body).sort(), ['byServiceType', 'success']);
    assert.equal(queries.length, 2);
    assert.ok(queries.every(limitedTo(officer)));
  });
});
