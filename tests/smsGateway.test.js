process.env.NODE_ENV = 'test';

import test from 'node:test';
import assert from 'node:assert/strict';
import { getSmsConfig } from '../sms-gateway/config.js';
import { formatPhoneNumber, sendSms } from '../sms-gateway/smsClient.js';
import {
  normalizePhone,
  requestOtp,
  validateOtp,
  inMemoryOtpStore,
  inMemoryLockoutStore,
} from '../services/otpService.js';

function saveEnv(keys) {
  const snapshot = {};
  for (const k of keys) snapshot[k] = process.env[k];
  return () => {
    for (const k of keys) {
      if (snapshot[k] === undefined) delete process.env[k];
      else process.env[k] = snapshot[k];
    }
  };
}

test('SMS Gateway Config Validation (getSmsConfig)', async (t) => {
  const restoreEnv = saveEnv([
    'SMS_GATEWAY_URL',
    'SMS_USERNAME',
    'SMS_PASSWORD',
    'SMS_DRY_RUN',
    'SMS_TIMEOUT_MS',
  ]);
  t.after(restoreEnv);

  await t.test('throws when SMS_DRY_RUN=false and required env vars are missing', () => {
    process.env.SMS_DRY_RUN = 'false';
    delete process.env.SMS_GATEWAY_URL;
    delete process.env.SMS_USERNAME;
    delete process.env.SMS_PASSWORD;

    assert.throws(() => getSmsConfig(), /Missing SMS gateway config/);
  });

  await t.test('normalizes cloud /api/3rdparty/v1, :443, bare host, and trailing slashes', () => {
    process.env.SMS_DRY_RUN = 'false';
    process.env.SMS_USERNAME = 'demoUser';
    process.env.SMS_PASSWORD = 'demoPassword';

    for (const rawUrl of [
      'https://api.sms-gate.app/api/3rdparty/v1/',
      'https://api.sms-gate.app:443',
      'https://api.sms-gate.app',
    ]) {
      process.env.SMS_GATEWAY_URL = rawUrl;
      const cfg = getSmsConfig();
      assert.equal(cfg.dryRun, false);
      assert.equal(cfg.baseUrl, 'https://api.sms-gate.app/3rdparty/v1');
      assert.equal(cfg.username, 'demoUser');
      assert.equal(cfg.password, 'demoPassword');
    }
  });

  await t.test('succeeds without credentials when SMS_DRY_RUN=true', () => {
    process.env.SMS_DRY_RUN = 'true';
    delete process.env.SMS_GATEWAY_URL;
    delete process.env.SMS_USERNAME;
    delete process.env.SMS_PASSWORD;

    const cfg = getSmsConfig();
    assert.equal(cfg.dryRun, true);
  });
});

test('Phone Number Formatting (formatPhoneNumber)', () => {
  assert.equal(formatPhoneNumber('0774409720'), '+94774409720');
  assert.equal(formatPhoneNumber('774409720'), '+94774409720');
  assert.equal(formatPhoneNumber('94774409720'), '+94774409720');
  assert.equal(formatPhoneNumber('+94774409720'), '+94774409720');
  assert.equal(formatPhoneNumber('+14155550199'), '+14155550199');
});

test('SMS Client (sendSms)', async (t) => {
  const restoreEnv = saveEnv([
    'SMS_GATEWAY_URL',
    'SMS_USERNAME',
    'SMS_PASSWORD',
    'SMS_DRY_RUN',
  ]);
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv();
  });

  await t.test('returns dryRun response without network call when SMS_DRY_RUN=true', async () => {
    process.env.SMS_DRY_RUN = 'true';
    let fetchCalled = false;
    global.fetch = async () => {
      fetchCalled = true;
      throw new Error('fetch should not run in dry-run mode');
    };

    const res = await sendSms({
      phone: '0774409720',
      message: "Your OTP for EasyApply login 123456 don't share with others",
    });

    assert.equal(fetchCalled, false);
    assert.equal(res.dryRun, true);
    assert.equal(res.queued, true);
    assert.deepEqual(res.phoneNumbers, ['+94774409720']);
  });

  await t.test('posts Basic Auth + dual payload to /messages when SMS_DRY_RUN=false', async () => {
    process.env.SMS_DRY_RUN = 'false';
    process.env.SMS_GATEWAY_URL = 'https://api.sms-gate.app/3rdparty/v1';
    process.env.SMS_USERNAME = 'appUser';
    process.env.SMS_PASSWORD = 'appPassword';

    let capturedUrl = '';
    let capturedOpts = null;
    global.fetch = async (url, opts) => {
      capturedUrl = url;
      capturedOpts = opts;
      return new Response(JSON.stringify({ id: 'msg-1', state: 'Pending' }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const res = await sendSms({
      phone: '0774409720',
      message: "Your OTP for EasyApply login 654321 don't share with others",
      simNumber: 1,
    });

    assert.equal(capturedUrl, 'https://api.sms-gate.app/3rdparty/v1/messages');
    assert.equal(capturedOpts.method, 'POST');
    assert.equal(
      capturedOpts.headers.Authorization,
      'Basic ' + Buffer.from('appUser:appPassword').toString('base64')
    );

    const parsed = JSON.parse(capturedOpts.body);
    assert.deepEqual(parsed.phoneNumbers, ['+94774409720']);
    assert.equal(parsed.message, undefined);
    assert.equal(parsed.textMessage.text, "Your OTP for EasyApply login 654321 don't share with others");
    assert.equal(parsed.simNumber, 1);
    assert.equal(res.id, 'msg-1');
  });

  await t.test('falls back to /message when /messages returns 404 (Local Server compatibility)', async () => {
    process.env.SMS_DRY_RUN = 'false';
    process.env.SMS_GATEWAY_URL = 'http://192.168.1.20:8080';
    process.env.SMS_USERNAME = 'localUser';
    process.env.SMS_PASSWORD = 'localPass';

    const calledUrls = [];
    global.fetch = async (url) => {
      calledUrls.push(url);
      if (url.endsWith('/messages')) {
        return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
      }
      return new Response(JSON.stringify({ id: 'local-1', state: 'Pending' }), { status: 200 });
    };

    const res = await sendSms({ phone: '771122334', message: 'Local test' });
    assert.deepEqual(calledUrls, [
      'http://192.168.1.20:8080/messages',
      'http://192.168.1.20:8080/message',
    ]);
    assert.equal(res.id, 'local-1');
  });

  await t.test('throws enriched error when gateway responds with 401/500', async () => {
    process.env.SMS_DRY_RUN = 'false';
    process.env.SMS_GATEWAY_URL = 'https://api.sms-gate.app/3rdparty/v1';
    process.env.SMS_USERNAME = 'bad';
    process.env.SMS_PASSWORD = 'creds';

    global.fetch = async () =>
      new Response(JSON.stringify({ message: 'Invalid credentials' }), { status: 401 });

    await assert.rejects(
      () => sendSms({ phone: '0771122334', message: 'Fail test' }),
      (err) => {
        assert.equal(err.statusCode, 401);
        assert.equal(err.message, 'Invalid credentials');
        assert.deepEqual(err.details, { message: 'Invalid credentials' });
        return true;
      }
    );
  });
});

test('OTP Service Dual Verification (SMS OTP || 000000)', async (t) => {
  const restoreEnv = saveEnv([
    'SMS_GATEWAY_URL',
    'SMS_USERNAME',
    'SMS_PASSWORD',
    'SMS_DRY_RUN',
    'OTP_ALLOW_DEMO_CODE',
    'NODE_ENV',
  ]);
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv();
  });
  delete process.env.OTP_ALLOW_DEMO_CODE;

  await t.test('sends formatted SMS OTP and accepts the generated 6-digit SMS code', async () => {
    process.env.SMS_DRY_RUN = 'false';
    process.env.SMS_GATEWAY_URL = 'https://api.sms-gate.app/3rdparty/v1';
    process.env.SMS_USERNAME = 'u';
    process.env.SMS_PASSWORD = 'p';

    const phone = '0776655441';
    const clean = normalizePhone(phone);
    inMemoryOtpStore.delete(clean);
    inMemoryLockoutStore.delete(clean);

    let sentPayload = null;
    global.fetch = async (_url, opts) => {
      sentPayload = JSON.parse(opts.body);
      return new Response(JSON.stringify({ id: 'sms-otp-1' }), { status: 202 });
    };

    await requestOtp(phone);
    assert.ok(sentPayload, 'SMS gateway should be invoked');
    assert.deepEqual(sentPayload.phoneNumbers, ['+94776655441']);
    assert.match(
      sentPayload.textMessage.text,
      /^Your OTP for EasyApply login \d{6} don't share with others$/
    );

    const smsCode = sentPayload.textMessage.text.match(/\d{6}/)[0];
    const verifyRes = await validateOtp(phone, smsCode);
    assert.equal(verifyRes.success, true);
  });

  await t.test('rejects 000000 unless the demo code is switched on outside production', async () => {
    global.fetch = async () => new Response(JSON.stringify({ id: 'sms-otp-2' }), { status: 202 });
    const phone = '0776655443';
    const fresh = async () => {
      inMemoryOtpStore.delete(normalizePhone(phone));
      inMemoryLockoutStore.delete(normalizePhone(phone));
      await requestOtp(phone);
    };

    await fresh();
    await assert.rejects(validateOtp(phone, '000000'), /Invalid verification code/);

    process.env.OTP_ALLOW_DEMO_CODE = 'true';
    process.env.NODE_ENV = 'production';
    await assert.rejects(validateOtp(phone, '000000'), /Invalid verification code/);

    process.env.NODE_ENV = 'test';
    delete process.env.OTP_ALLOW_DEMO_CODE;
  });

  await t.test('keeps the 000000 fallback for development when it is switched on', async () => {
    process.env.OTP_ALLOW_DEMO_CODE = 'true';
    process.env.SMS_DRY_RUN = 'false';
    process.env.SMS_GATEWAY_URL = 'https://api.sms-gate.app/3rdparty/v1';
    process.env.SMS_USERNAME = 'u';
    process.env.SMS_PASSWORD = 'p';

    const phone = '0776655442';
    const clean = normalizePhone(phone);
    inMemoryOtpStore.delete(clean);
    inMemoryLockoutStore.delete(clean);

    // Simulate gateway phone offline / HTTP 503
    global.fetch = async () => new Response(JSON.stringify({ message: 'Device offline' }), { status: 503 });

    const reqRes = await requestOtp(phone);
    assert.equal(reqRes.success, true);

    const verifyFallback = await validateOtp(phone, '000000');
    assert.equal(verifyFallback.success, true);
  });
});
