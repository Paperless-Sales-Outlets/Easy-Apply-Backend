import test from 'node:test';
import assert from 'node:assert/strict';
import { SRI_LANKA_DISTRICTS, validateProfileAddress } from '../utils/profileAddress.js';

const invalid = (field, value) => field in validateProfileAddress({ [field]: value });

test('profile address validation', () => {
  assert.equal(SRI_LANKA_DISTRICTS.length, 25);

  for (const v of ['1234', 'abc234', '07 Colombo', '@@']) assert.ok(invalid('city', v), v);
  for (const v of ['', 'Kandy', 'Colombo 07', 'Ja-Ela', 'Nuwara Eliya (Rural)', 'කොළඹ', 'கொழும்பு 07']) assert.ok(!invalid('city', v), v);

  for (const v of ['ABCD', '1234', '123456', '10 250']) assert.ok(invalid('postalCode', v), v);
  for (const v of ['', '00100', ' 10250 ', 10250]) assert.ok(!invalid('postalCode', v), String(v));

  for (const v of ['abc234', '1234', 'Atlantis']) assert.ok(invalid('district', v), v);
  for (const v of ['', 'Colombo', 'nuwara eliya', 'Kandy District']) assert.ok(!invalid('district', v), v);
});
