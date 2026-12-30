// Validation for the editable profile address fields.
// Mirrored in Easy-Apply-Frontend/src/shared/utils/profileAddress.js; keep the two in step.
import { SRI_LANKA_TOWN_DISTRICT_MAP } from './nicParser.js';

export const SRI_LANKA_DISTRICTS = [...new Set(Object.values(SRI_LANKA_TOWN_DISTRICT_MAP))].sort();

const DISTRICT_KEYS = new Set(SRI_LANKA_DISTRICTS.map((d) => d.toLowerCase()));

// Starts with a letter in any script. Digits are allowed only as a separate
// part ("Colombo 07"), never joined to a word ("abc234").
const isCity = (v) => /^\p{L}[\p{L}\p{M}\p{Cf}\d\s.,'’()/-]*$/u.test(v) && !/[\p{L}\p{M}]\d|\d[\p{L}\p{M}]/u.test(v);
const isDistrict = (v) => DISTRICT_KEYS.has(v.toLowerCase().replace(/\s+/g, ' ').replace(/ district$/, ''));
const isPostalCode = (v) => /^\d{5}$/.test(v);

const RULES = {
  city: [isCity, 'Enter a valid city name, e.g. Kandy or Colombo 07.'],
  district: [isDistrict, 'Enter a valid Sri Lankan district, e.g. Gampaha.'],
  postalCode: [isPostalCode, 'Enter a valid 5-digit postal code, e.g. 10250.'],
};

/** Returns { field: message } for each invalid field. Blank fields are optional and pass. */
export function validateProfileAddress(values = {}) {
  const errors = {};
  for (const [field, [isValid, message]] of Object.entries(RULES)) {
    const value = String(values[field] ?? '').trim();
    if (value && !isValid(value)) errors[field] = message;
  }
  return errors;
}
