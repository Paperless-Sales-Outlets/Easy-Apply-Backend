// Minimum strength for any password being set (new account or password change).
// Never applied at sign-in, so accounts with older passwords keep working.
// The frontend copy is src/shared/utils/passwordPolicy.js — keep them in step.

export const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_BYTES = 72; // bcrypt silently ignores anything longer

/** A complete bcrypt hash, as stored in password_hash. */
export const BCRYPT_HASH = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

const COMMON_PATTERNS = ['password', 'passw0rd', 'qwerty', 'admin123', '12345678'];

/**
 * Returns why the password is not acceptable, or null when it is. The message
 * never repeats the password.
 */
export function passwordProblem(password, { email, employeeNumber } = {}) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    return `Password must be no longer than ${MAX_PASSWORD_BYTES} bytes`;
  }
  if (/\s/.test(password)) return 'Password cannot contain spaces';
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
    return 'Password must include an uppercase letter, a lowercase letter, a number and a symbol';
  }
  // A value shaped like a stored hash must never be taken for one.
  if (/^\$2[aby]\$/.test(password)) return 'Password cannot start with "$2a$", "$2b$" or "$2y$"';

  const lower = password.toLowerCase();
  if (COMMON_PATTERNS.some((pattern) => lower.includes(pattern))) {
    return 'Password is too easy to guess: avoid common words and number sequences';
  }
  const personal = [String(email || '').split('@')[0], String(employeeNumber || '')]
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value.length >= 4);
  if (personal.some((value) => lower.includes(value))) {
    return 'Password cannot contain your email name or employee number';
  }
  return null;
}
