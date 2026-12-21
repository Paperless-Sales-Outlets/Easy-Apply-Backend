// Password rules, default-account seeding and sign-in. No database: pool.query is
// replaced by an in-memory fake, so the real controllers, models and bcrypt run.
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-access';
process.env.JWT_REFRESH_SECRET = 'test-refresh';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { pool } from '../config/db.js';
import { passwordProblem, BCRYPT_HASH } from '../utils/passwordPolicy.js';
import { seedingBlockedReason, seedDefaultAccounts } from '../utils/seedAccounts.js';
import { createAdminUser, updateAdminUser } from '../controllers/admin/usersController.js';
import { createSalesOfficer } from '../controllers/admin/salesOfficerController.js';
import { register, login } from '../controllers/authController.js';
import User from '../models/User.js';

const STRONG = 'Tr4in-Lamp#Ocean';
const WEAK = ['', 'abc123', 'Short1!a', 'alllowercase1!', 'NOLOWERCASE1!', 'NoNumbers!!here', 'NoSymbols1234x',
  'Has spaces 1!Aa', 'Password123!', `Aa1!${'x'.repeat(70)}`];

let queries;
let rows; // table name -> row returned by SELECT
beforeEach(() => {
  queries = [];
  rows = {};
});

pool.query = async (text, params = []) => {
  queries.push({ text, params });
  const table = text.match(/(?:FROM|INTO|UPDATE)\s+([a-z_]+)/i)?.[1];
  if (/^\s*SELECT/i.test(text)) return { rows: rows[table] ? [{ ...rows[table] }] : [], rowCount: rows[table] ? 1 : 0 };
  return { rows: [{ id: 'new-id', role: table === 'customers' ? params[3] : 'Staff', name: 'x' }], rowCount: 1 };
};

async function call(handler, req) {
  const result = { status: 200, body: null, error: null };
  const res = {
    status(code) { result.status = code; return res; },
    json(body) { result.body = body; return res; },
  };
  await handler({ body: {}, params: {}, ip: '127.0.0.1', get: () => '', headers: {}, ...req }, res, (error) => { result.error = error; });
  return result;
}

const wrote = (table) => queries.filter((q) => new RegExp(`(INSERT INTO|UPDATE) ${table}\\b`, 'i').test(q.text));

test('weak passwords are rejected and the message never repeats them', () => {
  for (const password of WEAK) {
    const problem = passwordProblem(password);
    assert.ok(problem, `accepted a weak password of length ${password.length}`);
    if (password) assert.ok(!problem.includes(password));
  }
  assert.ok(passwordProblem('Nimal.perera#1', { email: 'nimal.perera@slt.com.lk' }));
  assert.ok(passwordProblem('Xy!095756-abc', { employeeNumber: '095756' }));
});

test('a strong password is accepted', () => {
  assert.equal(passwordProblem(STRONG, { email: 'a.user@slt.com.lk', employeeNumber: '095756' }), null);
});

test('models hash a password even when it only looks like a hash prefix', async () => {
  await User.create({ name: 'x', email: 'x@slt.com.lk', role: 'Staff', password: '$2a-not-a-hash' });
  const stored = wrote('users')[0].params[8];
  assert.match(stored, BCRYPT_HASH);
  assert.ok(await bcrypt.compare('$2a-not-a-hash', stored));
});

test('admin user creation rejects a weak password and stores a strong one only as a hash', async () => {
  rows.staff_roles = { id: 'r1', name: 'Staff', permissions: [] };
  const body = { name: 'New Person', email: 'new.person@slt.com.lk', employeeNumber: '123456', role: 'Staff' };

  const weak = await call(createAdminUser, { body: { ...body, password: 'abc123' } });
  assert.equal(weak.status, 400);
  assert.equal(wrote('users').length, 0);

  const strong = await call(createAdminUser, { body: { ...body, password: STRONG } });
  assert.equal(strong.status, 201, strong.error?.message);
  const insert = wrote('users')[0];
  assert.ok(await bcrypt.compare(STRONG, insert.params[8]));
  assert.ok(!JSON.stringify(queries).includes(STRONG), 'plain text reached the database or audit log');
});

test('admin password update applies the same rule; other edits need no password', async () => {
  rows.users = { id: 'u1', name: 'Person', email: 'person@slt.com.lk', role: 'Staff', employee_number: '123456', permissions: [], password_hash: await bcrypt.hash('old', 4) };

  const weak = await call(updateAdminUser, { params: { id: 'u1' }, body: { password: 'abc123' } });
  assert.equal(weak.status, 400);
  assert.equal(wrote('users').length, 0);

  const rename = await call(updateAdminUser, { params: { id: 'u1' }, body: { name: 'Renamed' } });
  assert.equal(rename.status, 200, rename.error?.message);

  queries = [];
  const strong = await call(updateAdminUser, { params: { id: 'u1' }, body: { password: STRONG } });
  assert.equal(strong.status, 200, strong.error?.message);
  assert.ok(await bcrypt.compare(STRONG, wrote('users')[0].params[8]));
  assert.ok(queries.some((q) => /refresh_tokens/i.test(q.text)), 'old sessions were not ended');
});

test('sales officer creation applies the same rule', async () => {
  const result = await call(createSalesOfficer, {
    body: { employeeNumber: '123456', name: 'Officer One', email: 'officer@slt.com.lk', password: 'abc123' },
  });
  assert.equal(result.status, 400);
  assert.equal(wrote('users').length, 0);
});

test('public registration cannot choose a role and rejects a weak password', async () => {
  const body = { name: 'Customer', phone: '0770000001', NIC: '200012345678', role: 'Admin' };

  const weak = await call(register, { body: { ...body, password: 'abc123' } });
  assert.equal(weak.status, 400);
  assert.equal(wrote('customers').length, 0);

  const created = await call(register, { body });
  assert.equal(created.status, 201, created.error?.message);
  assert.equal(wrote('customers')[0].params[3], 'Customer');
});

test('sign-in still works for an account whose password predates the rule', async () => {
  rows.users = { id: 'u1', name: 'Old', email: 'old.account@slt.com.lk', role: 'Admin', is_active: true, password_hash: await bcrypt.hash('abc123', 4) };

  const ok = await call(login, { body: { email: 'Old.Account@slt.com.lk', password: 'abc123' } });
  assert.equal(ok.status, 200, ok.error?.message);
  assert.ok(ok.body.accessToken);

  const wrong = await call(login, { body: { email: 'old.account@slt.com.lk', password: 'nope' } });
  assert.equal(wrong.status, 401);
});

const DEV = { NODE_ENV: 'development', ALLOW_DEFAULT_SEEDING: 'true', DATABASE_URL: 'postgresql://u:p@localhost:5432/db', SEED_DEFAULT_PASSWORD: STRONG };

test('default seeding is disabled in production and on any hosted database', async () => {
  const blocked = [
    { ...DEV, NODE_ENV: 'production' },
    { ...DEV, NODE_ENV: undefined },
    { ...DEV, ALLOW_DEFAULT_SEEDING: undefined },
    { ...DEV, DATABASE_URL: 'postgresql://u:p@db.example.supabase.co:5432/postgres' },
    { ...DEV, DATABASE_URL: 'postgresql://u:p@localhost:5432/db?host=db.example.com' },
    { ...DEV, DATABASE_URL: 'not a url' },
  ];
  const client = { query: () => assert.fail('seeding touched the database') };
  for (const env of blocked) {
    assert.ok(seedingBlockedReason(env));
    assert.equal(await seedDefaultAccounts(client, env, () => {}), false);
  }
});

test('local development still seeds the demo accounts, without logging the password', async () => {
  const sql = [];
  const logs = [];
  const client = { query: async (text, params) => { sql.push({ text, params }); return { rows: [{ id: 'o1' }] }; } };

  assert.equal(await seedDefaultAccounts(client, DEV, (line) => logs.push(line)), true);
  assert.equal(sql.length, 3);
  assert.ok(await bcrypt.compare(STRONG, sql[0].params[6]));
  assert.ok(!logs.join('\n').includes(STRONG));
  await assert.rejects(seedDefaultAccounts(client, { ...DEV, SEED_DEFAULT_PASSWORD: '' }, () => {}), /SEED_DEFAULT_PASSWORD/);
});
