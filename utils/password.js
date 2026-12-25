/** The one rule for a staff password being set, on every screen that sets one. */
export const PASSWORD_MESSAGE = 'Password must be at least 6 characters and contain no spaces';

export const isValidPassword = (password) => {
  const text = String(password ?? '');
  return text.length >= 6 && !/\s/.test(text);
};
