process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test_access_secret_key_1234567890';

import test from 'node:test';
import assert from 'node:assert/strict';
import { setDbConnectedForTest } from '../config/db.js';
import NewConnectionDraft, { DRAFT_STATUS } from '../models/NewConnectionDraft.js';
import Customer from '../models/Customer.js';
import Connection from '../models/Connection.js';
import { getDraft, saveDraft, saveDraftPhoto, removeDraftPhoto } from '../controllers/draftController.js';
import { getCustomerProfile, syncCustomerOcr } from '../controllers/customerController.js';
import { issueDraftToken } from '../utils/draftToken.js';
import {
  NIC_VERIFICATION_KEY,
  NIC_VERIFICATION_ERROR_CODE,
  NIC_VERIFICATION_ERROR_MESSAGE,
} from '../utils/nicVerification.js';

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
  };
}

function createNextCapture() {
  let capturedError = null;
  const next = (err) => {
    if (err) capturedError = err;
  };
  next.getError = () => capturedError;
  return next;
}

test('NIC Verification Enforcement Before KYC Document Uploads', async (t) => {
  const originalDraftFindOne = NewConnectionDraft.findOne;
  const originalDraftCreate = NewConnectionDraft.create;
  const originalCustomerFindOne = Customer.findOne;
  const originalCustomerCreate = Customer.create;
  const originalConnectionFindOne = Connection.findOne;

  const mockDrafts = new Map();
  const mockCustomers = new Map();

  setDbConnectedForTest(true);

  const attachSave = (record) => {
    record.save = async function save() {
      this.updatedAt = new Date();
      mockDrafts.set(this.phone, this);
      return this;
    };
    return record;
  };

  NewConnectionDraft.findOne = async (filter = {}) => {
    const rec = mockDrafts.get(filter.phone);
    if (!rec) return null;
    if (filter.status && rec.status !== filter.status) return null;
    return rec;
  };

  NewConnectionDraft.create = async (data) => {
    const rec = attachSave({
      id: `draft_${Math.random().toString(36).slice(2, 10)}`,
      phone: data.phone,
      status: data.status || DRAFT_STATUS.ACTIVE,
      formData: data.formData || {},
      selectedProduct: data.selectedProduct || null,
      stepIndex: data.stepIndex || 0,
      photos: data.photos || {},
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mockDrafts.set(rec.phone, rec);
    return rec;
  };

  Customer.findOne = async (filter = {}) => {
    const clauses = filter.$or || [filter];
    for (const cust of mockCustomers.values()) {
      for (const clause of clauses) {
        if (clause.nic && cust.NIC && cust.NIC.toUpperCase() === String(clause.nic).toUpperCase()) {
          return cust;
        }
        if (clause.phone && cust.phone && String(cust.phone).endsWith(String(clause.phone).slice(-9))) {
          return cust;
        }
      }
    }
    return null;
  };

  Connection.findOne = async () => null;

  const originalProtoSave = Customer.prototype.save;
  Customer.prototype.save = async function mockCustomerSave() {
    if (!this._id && !this.id) {
      this._id = `cust_${Math.random().toString(36).slice(2, 10)}`;
      this.id = this._id;
    }
    mockCustomers.set(this._id, this);
    return this;
  };

  t.after(() => {
    NewConnectionDraft.findOne = originalDraftFindOne;
    NewConnectionDraft.create = originalDraftCreate;
    Customer.findOne = originalCustomerFindOne;
    Customer.create = originalCustomerCreate;
    Connection.findOne = originalConnectionFindOne;
    Customer.prototype.save = originalProtoSave;
    setDbConnectedForTest(false);
  });

  t.beforeEach(() => {
    mockDrafts.clear();
    mockCustomers.clear();
  });

  await t.test('1. Rejects direct document upload when NIC has not been verified', async () => {
    const phone = '771234567';

    for (const field of ['nicFront', 'nicBack', 'facePhoto', 'signature']) {
      const req = {
        draftPhone: phone,
        params: { field },
        body: { image: 'https://storage.example/drafts/fake.jpg' },
      };
      const res = createMockRes();
      const next = createNextCapture();

      await saveDraftPhoto(req, res, next);

      assert.equal(next.getError(), null);
      assert.equal(res.statusCode, 403);
      assert.equal(res.body.success, false);
      assert.equal(res.body.code, NIC_VERIFICATION_ERROR_CODE);
      assert.equal(res.body.message, NIC_VERIFICATION_ERROR_MESSAGE);
    }
  });

  await t.test('2. Cannot spoof NIC verification by sending nicVerified or _nicVerification in saveDraft', async () => {
    const phone = '772223344';

    const saveReq = {
      draftPhone: phone,
      body: {
        stepIndex: 2,
        formData: {
          nic: '199012345678',
          nicVerified: true,
          [NIC_VERIFICATION_KEY]: { verified: true, nic: '199012345678' },
        },
      },
    };
    const saveRes = createMockRes();
    await saveDraft(saveReq, saveRes, createNextCapture());
    assert.equal(saveRes.statusCode, 200);

    const saved = mockDrafts.get(phone);
    assert.equal(saved.formData.nicVerified, false);
    assert.equal(saved.formData[NIC_VERIFICATION_KEY], undefined);

    const photoReq = {
      draftPhone: phone,
      params: { field: 'nicFront' },
      body: { image: 'https://storage.example/drafts/nic-front.jpg' },
    };
    const photoRes = createMockRes();
    await saveDraftPhoto(photoReq, photoRes, createNextCapture());

    assert.equal(photoRes.statusCode, 403);
    assert.equal(photoRes.body.code, NIC_VERIFICATION_ERROR_CODE);
  });

  await t.test('3. Invalid NIC lookup does not mark verification as completed', async () => {
    const phone = '773334455';
    const draftToken = issueDraftToken(phone);

    const lookupReq = {
      headers: { 'x-draft-token': draftToken },
      query: { nic: '12345' },
    };
    const lookupRes = createMockRes();
    await getCustomerProfile(lookupReq, lookupRes, createNextCapture());
    assert.equal(lookupRes.statusCode, 404);

    const photoReq = {
      draftPhone: phone,
      params: { field: 'nicFront' },
      body: { image: 'https://storage.example/drafts/nic-front.jpg' },
    };
    const photoRes = createMockRes();
    await saveDraftPhoto(photoReq, photoRes, createNextCapture());

    assert.equal(photoRes.statusCode, 403);
    assert.equal(photoRes.body.code, NIC_VERIFICATION_ERROR_CODE);
  });

  await t.test('4. Valid NIC verification (new customer / 404 lookup) enables draft photo uploads', async () => {
    const phone = '774445566';
    const draftToken = issueDraftToken(phone);

    const lookupReq = {
      headers: { 'x-draft-token': draftToken },
      query: { nic: '199012345678' },
    };
    const lookupRes = createMockRes();
    await getCustomerProfile(lookupReq, lookupRes, createNextCapture());
    assert.equal(lookupRes.statusCode, 404);

    // Upload succeeds now that NIC was verified on the server
    const photoReq = {
      draftPhone: phone,
      params: { field: 'nicFront' },
      body: { image: 'https://storage.example/drafts/nic-front.jpg' },
    };
    const photoRes = createMockRes();
    await saveDraftPhoto(photoReq, photoRes, createNextCapture());
    assert.equal(photoRes.statusCode, 200);
    assert.equal(photoRes.body.success, true);

    // getDraft exposes nicVerified: true while hiding internal _nicVerification
    const getReq = { draftPhone: phone, query: {} };
    const getRes = createMockRes();
    await getDraft(getReq, getRes, createNextCapture());
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.body.draft.formData.nicVerified, true);
    assert.equal(getRes.body.draft.formData[NIC_VERIFICATION_KEY], undefined);
  });

  await t.test('5. Valid NIC verification (existing customer / 200 lookup) enables draft photo uploads', async () => {
    const phone = '775556677';
    const draftToken = issueDraftToken(phone);
    const existingCust = new Customer({
      _id: 'cust_1',
      name: 'Kamal Perera',
      phone: `0${phone}`,
      NIC: '199012345678',
      role: 'Customer',
      identityDocuments: {},
    });
    mockCustomers.set('cust_1', existingCust);

    const lookupReq = {
      headers: { 'x-draft-token': draftToken },
      query: { nic: '199012345678' },
    };
    const lookupRes = createMockRes();
    await getCustomerProfile(lookupReq, lookupRes, createNextCapture());
    assert.equal(lookupRes.statusCode, 200);
    assert.equal(lookupRes.body.success, true);

    const photoReq = {
      draftPhone: phone,
      params: { field: 'facePhoto' },
      body: { image: 'https://storage.example/drafts/selfie.jpg' },
    };
    const photoRes = createMockRes();
    await saveDraftPhoto(photoReq, photoRes, createNextCapture());
    assert.equal(photoRes.statusCode, 200);
    assert.equal(photoRes.body.success, true);
  });

  await t.test('6. Changing NIC after verification invalidates verification and blocks uploads until re-verified', async () => {
    const phone = '776667788';
    const draftToken = issueDraftToken(phone);

    // Verify first NIC
    await getCustomerProfile(
      { headers: { 'x-draft-token': draftToken }, query: { nic: '199012345678' } },
      createMockRes(),
      createNextCapture()
    );

    // Edit NIC to a different one in saveDraft
    await saveDraft(
      {
        draftPhone: phone,
        body: { stepIndex: 2, formData: { nic: '199512345678', nicVerified: true } },
      },
      createMockRes(),
      createNextCapture()
    );

    // Upload must now be rejected until 199512345678 is verified
    const blockedRes = createMockRes();
    await saveDraftPhoto(
      {
        draftPhone: phone,
        params: { field: 'nicBack' },
        body: { image: 'https://storage.example/drafts/nic-back.jpg' },
      },
      blockedRes,
      createNextCapture()
    );
    assert.equal(blockedRes.statusCode, 403);
    assert.equal(blockedRes.body.code, NIC_VERIFICATION_ERROR_CODE);
  });

  await t.test('7. syncCustomerOcr rejects KYC image sync without NIC verification, allows login sync without images', async () => {
    const phone = '777778899';
    const draftToken = issueDraftToken(phone);

    // Login sync (no images) remains allowed
    const loginSyncRes = createMockRes();
    await syncCustomerOcr(
      { headers: {}, body: { phone: `0${phone}`, email: 'user@example.com' } },
      loginSyncRes,
      createNextCapture()
    );
    assert.equal(loginSyncRes.statusCode, 200);

    // Image sync without NIC verification is rejected
    const unverifiedImgRes = createMockRes();
    await syncCustomerOcr(
      {
        headers: { 'x-draft-token': draftToken },
        body: {
          phone: `0${phone}`,
          nic: '199012345678',
          nicFront: 'https://storage.example/drafts/front.jpg',
        },
      },
      unverifiedImgRes,
      createNextCapture()
    );
    assert.equal(unverifiedImgRes.statusCode, 403);
    assert.equal(unverifiedImgRes.body.code, NIC_VERIFICATION_ERROR_CODE);

    // After NIC verification, image sync succeeds
    await getCustomerProfile(
      { headers: { 'x-draft-token': draftToken }, query: { nic: '199012345678' } },
      createMockRes(),
      createNextCapture()
    );

    const verifiedImgRes = createMockRes();
    await syncCustomerOcr(
      {
        headers: { 'x-draft-token': draftToken },
        body: {
          phone: `0${phone}`,
          nic: '199012345678',
          nicFront: 'https://storage.example/drafts/front.jpg',
        },
      },
      verifiedImgRes,
      createNextCapture()
    );
    assert.equal(verifiedImgRes.statusCode, 200);
    assert.equal(verifiedImgRes.body.success, true);
  });

  await t.test('8. Photo deletion remains allowed even if empty image is passed', async () => {
    const phone = '778889900';
    const res = createMockRes();
    await removeDraftPhoto(
      { draftPhone: phone, params: { field: 'nicFront' }, query: {} },
      res,
      createNextCapture()
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
  });

  await t.test('9. All KYC document upload paths (nicFront, nicBack, facePhoto, signature) work after verification and reject before', async () => {
    const phone = '779990011';
    const draftToken = issueDraftToken(phone);
    const fields = ['nicFront', 'nicBack', 'facePhoto', 'signature'];

    // Before verification: both saveDraftPhoto and syncCustomerOcr reject all 4 fields with 403
    for (const field of fields) {
      const draftRes = createMockRes();
      await saveDraftPhoto(
        {
          draftPhone: phone,
          params: { field },
          body: { image: `https://storage.example/drafts/${field}.jpg` },
        },
        draftRes,
        createNextCapture()
      );
      assert.equal(draftRes.statusCode, 403);
      assert.equal(draftRes.body.code, NIC_VERIFICATION_ERROR_CODE);

      const syncRes = createMockRes();
      await syncCustomerOcr(
        {
          headers: { 'x-draft-token': draftToken },
          body: {
            phone: `0${phone}`,
            nic: '199012345678',
            [field]: `https://storage.example/drafts/${field}.jpg`,
          },
        },
        syncRes,
        createNextCapture()
      );
      assert.equal(syncRes.statusCode, 403);
      assert.equal(syncRes.body.code, NIC_VERIFICATION_ERROR_CODE);
    }

    // Verify NIC
    await getCustomerProfile(
      { headers: { 'x-draft-token': draftToken }, query: { nic: '199012345678' } },
      createMockRes(),
      createNextCapture()
    );

    // After verification: all 4 fields succeed on both upload paths
    for (const field of fields) {
      const draftRes = createMockRes();
      await saveDraftPhoto(
        {
          draftPhone: phone,
          params: { field },
          body: { image: `https://storage.example/drafts/${field}.jpg` },
        },
        draftRes,
        createNextCapture()
      );
      assert.equal(draftRes.statusCode, 200);
      assert.equal(draftRes.body.success, true);

      const syncRes = createMockRes();
      await syncCustomerOcr(
        {
          headers: { 'x-draft-token': draftToken },
          body: {
            phone: `0${phone}`,
            nic: '199012345678',
            [field]: `https://storage.example/drafts/${field}.jpg`,
          },
        },
        syncRes,
        createNextCapture()
      );
      assert.equal(syncRes.statusCode, 200);
      assert.equal(syncRes.body.success, true);
    }
  });

  await t.test('10. Fails closed with HTTP 503 when database is disconnected across all upload paths', async () => {
    const phone = '771010101';
    const draftToken = issueDraftToken(phone);
    const fields = ['nicFront', 'nicBack', 'facePhoto', 'signature'];

    setDbConnectedForTest(false);
    try {
      for (const field of fields) {
        const draftRes = createMockRes();
        const draftNext = createNextCapture();
        await saveDraftPhoto(
          {
            draftPhone: phone,
            params: { field },
            body: { image: `https://storage.example/drafts/${field}.jpg` },
          },
          draftRes,
          draftNext
        );
        assert.equal(draftRes.statusCode, 503);
        assert.match(draftNext.getError()?.message || '', /unavailable/i);

        const syncRes = createMockRes();
        await syncCustomerOcr(
          {
            headers: { 'x-draft-token': draftToken },
            body: {
              phone: `0${phone}`,
              nic: '199012345678',
              [field]: `https://storage.example/drafts/${field}.jpg`,
            },
          },
          syncRes,
          createNextCapture()
        );
        assert.equal(syncRes.statusCode, 503);
        assert.equal(syncRes.body.success, false);
        assert.equal(syncRes.body.code, 'DB_UNAVAILABLE');
      }
    } finally {
      setDbConnectedForTest(true);
    }
  });

  await t.test('11. Fails closed with HTTP 503 when DB lookup throws during verification check', async () => {
    const phone = '772020202';
    const draftToken = issueDraftToken(phone);
    const savedFindOne = NewConnectionDraft.findOne;
    NewConnectionDraft.findOne = async () => {
      throw new Error('Connection terminated unexpectedly');
    };

    try {
      const draftRes = createMockRes();
      const draftNext = createNextCapture();
      await saveDraftPhoto(
        {
          draftPhone: phone,
          params: { field: 'nicFront' },
          body: { image: 'https://storage.example/drafts/nicFront.jpg' },
        },
        draftRes,
        draftNext
      );
      assert.equal(draftRes.statusCode, 503);
      assert.match(draftNext.getError()?.message || '', /unavailable/i);

      const syncRes = createMockRes();
      await syncCustomerOcr(
        {
          headers: { 'x-draft-token': draftToken },
          body: {
            phone: `0${phone}`,
            nic: '199012345678',
            facePhoto: 'https://storage.example/drafts/facePhoto.jpg',
          },
        },
        syncRes,
        createNextCapture()
      );
      assert.equal(syncRes.statusCode, 503);
      assert.equal(syncRes.body.code, 'DB_UNAVAILABLE');
    } finally {
      NewConnectionDraft.findOne = savedFindOne;
    }
  });
});
