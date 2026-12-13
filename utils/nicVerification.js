import NewConnectionDraft, { DRAFT_STATUS } from '../models/NewConnectionDraft.js';
import { cleanNic, parseNic, toNewFormat } from './sriLankaNic.js';
import { normalizeDraftPhone, verifyDraftToken } from './draftToken.js';

export const NIC_VERIFICATION_KEY = '_nicVerification';
export const NIC_VERIFICATION_ERROR_CODE = 'NIC_VERIFICATION_REQUIRED';
export const NIC_VERIFICATION_ERROR_MESSAGE = 'Please verify your NIC before uploading documents.';

/** Normalize a Sri Lankan NIC to its canonical uppercase form (12-digit when valid). */
export const normalizeNicValue = (raw) => {
  const cleaned = cleanNic(raw);
  if (!cleaned) return '';
  return toNewFormat(cleaned) || cleaned;
};

/** Returns parsed NIC details if valid, or null otherwise. */
export const validateServerNic = (raw) => {
  const cleaned = cleanNic(raw);
  if (!cleaned || cleaned.startsWith('NIC-')) return null;
  return parseNic(cleaned);
};

/**
 * Check whether the server-recorded NIC verification on a draft is valid
 * and optionally matches an expected NIC number.
 */
export const hasVerifiedNic = (draft, expectedNic = null) => {
  const verification = draft?.formData?.[NIC_VERIFICATION_KEY];
  if (!verification || verification.verified !== true) return false;

  const parsed = validateServerNic(verification.nic);
  if (!parsed) return false;

  if (expectedNic) {
    const expectedNorm = normalizeNicValue(expectedNic);
    const verifiedNorm = verification.normalizedNic || parsed.normalized || normalizeNicValue(verification.nic);
    if (!expectedNorm || expectedNorm !== verifiedNorm) return false;
  }

  return true;
};

/**
 * Strip client-supplied verification flags so the frontend cannot spoof
 * NIC verification status, and preserve/clear the server-owned state based on
 * whether the draft's NIC changed.
 */
export const sanitizeDraftFormData = (incomingFormData = {}, existingDraft = null, photoFields = []) => {
  const cleanForm = { ...incomingFormData };
  photoFields.forEach((field) => delete cleanForm[field]);

  // Never trust verification flags sent by the client.
  delete cleanForm[NIC_VERIFICATION_KEY];
  delete cleanForm.nicVerified;

  const existingVerification = existingDraft?.formData?.[NIC_VERIFICATION_KEY];
  if (existingVerification?.verified === true) {
    const incomingNicNorm = normalizeNicValue(cleanForm.nic);
    const verifiedNorm =
      existingVerification.normalizedNic || normalizeNicValue(existingVerification.nic);

    if (incomingNicNorm && incomingNicNorm === verifiedNorm) {
      cleanForm[NIC_VERIFICATION_KEY] = existingVerification;
      cleanForm.nicVerified = true;
    } else if (!incomingNicNorm) {
      // Allow brief in-flight pre-NIC saves within 2s of verification not to wipe
      // a just-completed verification, unless the NIC was explicitly cleared later.
      const verifiedAtMs = existingVerification.verifiedAt
        ? new Date(existingVerification.verifiedAt).getTime()
        : 0;
      const recentlyVerified = verifiedAtMs > 0 && Date.now() - verifiedAtMs < 2000;
      if (recentlyVerified && existingVerification.nic) {
        cleanForm[NIC_VERIFICATION_KEY] = existingVerification;
        cleanForm.nic = existingVerification.nic;
        cleanForm.nicVerified = true;
      } else {
        cleanForm.nicVerified = false;
      }
    } else {
      // NIC changed to a different value — require fresh verification.
      cleanForm.nicVerified = false;
    }
  } else {
    cleanForm.nicVerified = false;
  }

  return cleanForm;
};

/**
 * Extract the trusted 9-digit session phone from `x-draft-token` or
 * an authenticated customer/user attached by auth middleware.
 */
export const extractVerifiedDraftPhone = (req) => {
  const token = req?.headers?.['x-draft-token'];
  if (token) {
    try {
      return verifyDraftToken(token);
    } catch {
      return '';
    }
  }

  const accountPhone = req?.customer?.phone || req?.user?.phone;
  if (accountPhone) {
    const normalized = normalizeDraftPhone(accountPhone);
    return normalized.length === 9 ? normalized : '';
  }

  return '';
};

/**
 * Record a trusted server-side NIC verification on the customer's active draft
 * after `GET /api/customers/profile?nic=...` validates the NIC format and looks
 * up the customer record.
 */
export const recordServerNicVerification = async ({ phone, nic, customerFound = false }) => {
  const cleanPhone = normalizeDraftPhone(phone);
  const parsed = validateServerNic(nic);
  if (cleanPhone.length !== 9 || !parsed) return null;

  const verification = {
    verified: true,
    nic: parsed.nic,
    normalizedNic: parsed.normalized || parsed.nic,
    customerFound: Boolean(customerFound),
    verifiedAt: new Date().toISOString(),
  };

  const existing = await NewConnectionDraft.findOne({
    phone: cleanPhone,
    status: DRAFT_STATUS.ACTIVE,
  });

  if (existing) {
    existing.formData = {
      ...(existing.formData || {}),
      nic: parsed.nic,
      nicVerified: true,
      [NIC_VERIFICATION_KEY]: verification,
    };
    return await existing.save();
  }

  return await NewConnectionDraft.create({
    phone: cleanPhone,
    status: DRAFT_STATUS.ACTIVE,
    stepIndex: 2,
    formData: {
      nic: parsed.nic,
      nicVerified: true,
      [NIC_VERIFICATION_KEY]: verification,
    },
  });
};
