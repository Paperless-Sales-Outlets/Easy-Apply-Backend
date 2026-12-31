// Refresh-token cleanup, refresh and revocation. No database: pool.query is
// replaced by an in-memory table, so the real controllers and model run.
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-access';
process.env.JWT_REFRESH_SECRET = 'test-refresh';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { pool, setDbConnectedForTest } from '../config/db.js';
import RefreshToken from '../models/RefreshToken.js';
import { refresh, logout, generateRefreshToken } from '../controllers/authController.js';
import { updateAdminUser } from '../controllers/admin/usersController.js';
import { runRefreshTokenCleanup, startRefreshTokenCleanupScheduler } from '../services/refreshTokenCleanupService.js';
import { enterMaintenance, leaveMaintenance } from '../services/backup/maintenance.js';

const HOUR = 3600 * 1000;
const account = { id: 'u1', name: 'Person', email: 'person@slt.com.lk', role: 'Staff', is_active: true, permissions: [] };

let tokens;
let failWith; // makes the next token query throw
beforeEach(() => {
  tokens = [];
  failWith = null;
  setDbConnectedForTest(true);
  delete process.env.REFRESH_TOKEN_CLEANUP; // a developer .env may have switched it off
});

pool.query = async (text, params = []) => {
  if (!/refresh_tokens/.test(text)) {
    return /^\s*(SELECT|UPDATE)/i.test(text) && /\busers\b/.test(text)
      ? { rows: [{ ...account }], rowCount: 1 }
      : { rows: [{ id: 'x' }], rowCount: 1 };
  }
  if (failWith) throw new Error(failWith);
  if (/^\s*SELECT/.test(text)) return { rows: tokens.filter((t) => t.token === params[0]) };
  if (/^\s*INSERT/.test(text)) {
    const row = { user_id: params[0], token: params[1], expires_at: params[2] };
    tokens.push(row);
    return { rows: [row] };
  }
  const before = tokens.length;
  const expired = (t) => t.expires_at <= new Date();
  if (/expires_at <= NOW\(\) AND user_id/.test(text)) tokens = tokens.filter((t) => !(expired(t) && t.user_id === params[0]));
  else if (/expires_at <= NOW\(\)$/.test(text)) tokens = tokens.filter((t) => !expired(t));
  else if (/WHERE token = \$1$/.test(text)) tokens = tokens.filter((t) => t.token !== params[0]);
  else if (/WHERE user_id = \$1$/.test(text)) tokens = tokens.filter((t) => t.user_id !== params[0]);
  else assert.fail(`unexpected statement: ${text}`);
  return { rows: [], rowCount: before - tokens.length };
};

const seed = (token, userId, msFromNow) => tokens.push({ user_id: userId, token, expires_at: new Date(Date.now() + msFromNow) });
const names = () => tokens.map((t) => t.token).sort();
const session = () => {
  const token = generateRefreshToken({ _id: 'u1' });
  seed(token, 'u1', HOUR);
  return token;
};

async function call(handler, body, extra = {}) {
  const result = { status: 200, body: null, error: null };
  const res = {
    statusCode: 200,
    status(code) { result.status = code; return res; },
    json(payload) { result.body = payload; return res; },
  };
  await handler({ body, params: {}, ip: '127.0.0.1', headers: {}, ...extra }, res, (error) => { result.error = error; });
  return result;
}

async function quietly(fn) {
  const lines = [];
  const { log, error } = console;
  console.log = console.error = (...args) => lines.push(args.join(' '));
  try {
    return { value: await fn(), output: lines.join('\n') };
  } finally {
    Object.assign(console, { log, error });
  }
}

test('cleanup removes expired tokens, keeps valid ones and logs no token values', async () => {
  seed('old-a', 'u1', -HOUR);
  seed('old-b', 'u2', -1000);
  seed('live-a', 'u1', HOUR);
  seed('live-b', 'u2', 7 * 24 * HOUR);

  const { value, output } = await quietly(runRefreshTokenCleanup);
  assert.equal(value, 2);
  assert.deepEqual(names(), ['live-a', 'live-b']);
  assert.match(output, /removed 2 expired/);
  assert.doesNotMatch(output, /old-a|live-a/);
});

test('a new token clears only that account\'s expired ones, and a failed purge does not fail sign-in', async () => {
  seed('mine-old', 'u1', -HOUR);
  seed('mine-live', 'u1', HOUR);
  seed('theirs-old', 'u2', -HOUR);

  await RefreshToken.create({ userId: 'u1', token: 'mine-new', expiresAt: new Date(Date.now() + HOUR) });
  assert.deepEqual(names(), ['mine-live', 'mine-new', 'theirs-old']);

  const original = RefreshToken.deleteExpired;
  RefreshToken.deleteExpired = async () => { throw new Error('boom'); };
  try {
    const { value } = await quietly(() => RefreshToken.create({ userId: 'u1', token: 'another', expiresAt: new Date(Date.now() + HOUR) }));
    assert.equal(value.token, 'another');
  } finally {
    RefreshToken.deleteExpired = original;
  }
});

test('with cleanup switched off, signing in deletes nothing', async () => {
  process.env.REFRESH_TOKEN_CLEANUP = 'off';
  seed('mine-old', 'u1', -HOUR);
  await RefreshToken.create({ userId: 'u1', token: 'mine-new', expiresAt: new Date(Date.now() + HOUR) });
  assert.deepEqual(names(), ['mine-new', 'mine-old']);
});

test('refresh works, also when several requests arrive together', async () => {
  const token = session();
  const results = await Promise.all(Array.from({ length: 5 }, () => call(refresh, { refreshToken: token })));
  for (const result of results) {
    assert.equal(result.status, 200, result.error?.message);
    assert.equal(jwt.verify(result.body.accessToken, 'test-access').id, 'u1');
  }
  assert.equal(tokens.length, 1);
});

test('a logged-out token cannot be used again', async () => {
  const token = session();
  assert.equal((await call(logout, { refreshToken: token })).status, 200);
  const after = await call(refresh, { refreshToken: token });
  assert.equal(after.status, 401);
  assert.equal(after.body, null);
});

test('operator objects cannot read or delete sessions', async () => {
  session();
  session();
  for (const refreshToken of [{ $ne: 'x' }, { $exists: true }, ['a'], 1]) {
    assert.equal((await call(logout, { refreshToken })).status, 400);
    assert.equal((await call(refresh, { refreshToken })).status, 400);
  }
  assert.equal(tokens.length, 2);
  await assert.rejects(RefreshToken.deleteMany({ userId: undefined }), /without a filter/);
  assert.equal(tokens.length, 2);
});

test('deactivating a user ends their sessions', async () => {
  session();
  seed('other', 'u2', HOUR);
  const result = await call(updateAdminUser, { isActive: false }, { params: { id: 'u1' }, user: { _id: 'admin' } });
  assert.equal(result.status, 200, result.error?.message);
  assert.deepEqual(names(), ['other']);
});

test('a database failure during refresh is a server error, not a rejected token', async () => {
  const token = session();
  failWith = 'connection lost';
  const result = await call(refresh, { refreshToken: token });
  assert.equal(result.status, 200); // left for the error handler, which answers 500
  assert.equal(result.error.message, 'connection lost');
});

test('cleanup never throws, and waits while the database is down or being restored', async () => {
  seed('old', 'u1', -HOUR);
  setDbConnectedForTest(false);
  assert.equal(await runRefreshTokenCleanup(), null);
  setDbConnectedForTest(true);
  enterMaintenance();
  assert.equal(await runRefreshTokenCleanup(), null);
  leaveMaintenance();
  failWith = 'timeout';
  assert.equal((await quietly(runRefreshTokenCleanup)).value, null);
  assert.equal(tokens.length, 1);
});

test('the scheduler runs on its interval, keeps running after a failure and can be switched off', async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const { log, error } = console;
  console.log = console.error = () => {};
  let timer;
  try {
    seed('old', 'u1', -HOUR);
    failWith = 'timeout';
    timer = startRefreshTokenCleanupScheduler(20, 5);
    await wait(60);
    assert.equal(tokens.length, 1);
    failWith = null;
    await wait(60);
    assert.equal(tokens.length, 0);
    assert.equal(timer.hasRef(), false, 'the timer must not keep the process alive');

    process.env.REFRESH_TOKEN_CLEANUP = 'off';
    assert.equal(startRefreshTokenCleanupScheduler(), null);
  } finally {
    clearInterval(timer);
    delete process.env.REFRESH_TOKEN_CLEANUP;
    Object.assign(console, { log, error });
  }
});
