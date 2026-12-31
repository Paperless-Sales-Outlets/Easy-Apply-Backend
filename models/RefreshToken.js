import { query, toCamelCase } from '../config/db.js';
import { buildWhereClause } from '../db/modelHelper.js';

// An empty filter (e.g. an undefined value) would delete every session.
const deletionClause = (filter) => {
  const clause = buildWhereClause(filter);
  if (!clause.whereText) throw new Error('Refusing to delete refresh tokens without a filter');
  return clause;
};

/** REFRESH_TOKEN_CLEANUP=off stops all expired-token removal, scheduled or at sign-in. */
export const isCleanupDisabled = () => String(process.env.REFRESH_TOKEN_CLEANUP || '').toLowerCase() === 'off';

const RefreshToken = {
  async findOne(filter = {}) {
    const { whereText, values } = buildWhereClause(filter);
    const sql = `SELECT id, user_id, token, expires_at, created_at FROM refresh_tokens ${whereText} LIMIT 1`;
    const res = await query(sql, values);
    return res.rows.length ? toCamelCase(res.rows[0]) : null;
  },

  async create(data) {
    const res = await query(
      `INSERT INTO refresh_tokens (user_id, token, expires_at, created_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (token) DO UPDATE
       SET expires_at = EXCLUDED.expires_at
       RETURNING *`,
      [data.userId, data.token, data.expiresAt]
    );
    // A new sign-in is a good moment to drop this account's dead tokens. The
    // token above is already saved, so a failure here must not fail the sign-in.
    if (!isCleanupDisabled()) {
      await RefreshToken.deleteExpired(data.userId).catch((err) =>
        console.error('[refresh-tokens] could not remove expired tokens:', err.message));
    }
    return toCamelCase(res.rows[0]);
  },

  /** Removes expired tokens, for one account or for all. Returns how many. */
  async deleteExpired(userId) {
    const res = userId
      ? await query('DELETE FROM refresh_tokens WHERE expires_at <= NOW() AND user_id = $1', [userId])
      : await query('DELETE FROM refresh_tokens WHERE expires_at <= NOW()');
    return res.rowCount;
  },

  async deleteOne(filter = {}) {
    const { whereText, values } = deletionClause(filter);
    await query(`DELETE FROM refresh_tokens ${whereText}`, values);
  },

  async deleteMany(filter = {}) {
    const { whereText, values } = deletionClause(filter);
    await query(`DELETE FROM refresh_tokens ${whereText}`, values);
  },
};

export default RefreshToken;
