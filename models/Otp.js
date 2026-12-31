import { query, toCamelCase } from '../config/db.js';
import { buildWhereClause } from '../db/modelHelper.js';

// How an OTP row ends. Rows are never deleted on use: their status records the outcome.
export const OTP_STATUS = Object.freeze({
  ACTIVE: 'ACTIVE',
  VERIFIED: 'VERIFIED',
  EXPIRED: 'EXPIRED',
  LOCKED: 'LOCKED',
});

export class OtpInstance {
  constructor(data = {}) {
    Object.assign(this, toCamelCase(data));
  }

  async save() {
    const res = await query(
      `UPDATE otps
       SET attempts = $1, code_hash = $2, expires_at = $3
       WHERE id = $4
       RETURNING *`,
      [this.attempts, this.codeHash, this.expiresAt, this.id || this._id]
    );
    if (res.rows.length > 0) {
      Object.assign(this, toCamelCase(res.rows[0]));
    }
    return this;
  }
}

// Shared SQL for closing an ACTIVE row: record the outcome and drop the code.
// Each outcome has its own date: verified_at for VERIFIED, locked_at for LOCKED.
// EXPIRED needs none: the code stopped working at expires_at.
// $1 is cast to VARCHAR everywhere: it is used as a column value and in comparisons,
// and PostgreSQL would otherwise infer two different types and refuse the query.
const CLOSE_SET = `
  status = $1::varchar,
  code_hash = NULL,
  verified_at = CASE WHEN $1::varchar = '${OTP_STATUS.VERIFIED}' THEN NOW() ELSE verified_at END,
  locked_at   = CASE WHEN $1::varchar = '${OTP_STATUS.LOCKED}'   THEN NOW() ELSE locked_at   END`;

const Otp = {
  /**
   * Newest OTP matching the filter. Only ACTIVE rows are returned unless the
   * filter names a status, so history rows are never mistaken for a live code.
   */
  async findOne(filter = {}) {
    const { whereText, values } = buildWhereClause({ status: OTP_STATUS.ACTIVE, ...filter });
    const sql = `SELECT id, identifier, type, code_hash, attempts, status, expires_at, verified_at, locked_at, created_at FROM otps ${whereText} ORDER BY created_at DESC LIMIT 1`;
    const res = await query(sql, values);
    return res.rows.length ? new OtpInstance(res.rows[0]) : null;
  },

  async create(data) {
    const res = await query(
      `INSERT INTO otps (identifier, type, code_hash, attempts, status, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       RETURNING *`,
      [
        data.identifier,
        data.type || 'mobile',
        data.codeHash || data.otp || '',
        data.attempts || 0,
        OTP_STATUS.ACTIVE,
        data.expiresAt,
      ]
    );
    return new OtpInstance(res.rows[0]);
  },

  /**
   * Ends one OTP with the given status. Only an ACTIVE row changes, so two
   * requests racing on the same code cannot both succeed.
   * Returns true when this call closed the row.
   */
  async close(id, status) {
    const res = await query(
      `UPDATE otps SET ${CLOSE_SET} WHERE id = $2 AND status = '${OTP_STATUS.ACTIVE}'`,
      [status, id]
    );
    return res.rowCount > 0;
  },

  /** Ends every ACTIVE OTP of a phone/email with the given status. */
  async closeActive(identifier, status) {
    await query(
      `UPDATE otps SET ${CLOSE_SET} WHERE identifier = $2 AND status = '${OTP_STATUS.ACTIVE}'`,
      [status, identifier]
    );
  },

  /** Marks ACTIVE OTPs whose time is up as EXPIRED (codes nobody came back for). */
  async expireStale() {
    const res = await query(
      `UPDATE otps
       SET status = '${OTP_STATUS.EXPIRED}', code_hash = NULL
       WHERE status = '${OTP_STATUS.ACTIVE}' AND expires_at < NOW()`
    );
    return res.rowCount;
  },

  /** Deletes finished OTP history older than `days` days. */
  async purgeHistory(days) {
    const res = await query(
      `DELETE FROM otps
       WHERE status <> '${OTP_STATUS.ACTIVE}'
         AND created_at < NOW() - make_interval(days => $1)`,
      [days]
    );
    return res.rowCount;
  },

  async deleteMany(filter = {}) {
    const { whereText, values } = buildWhereClause(filter);
    await query(`DELETE FROM otps ${whereText}`, values);
  },

  async deleteOne(filter = {}) {
    const { whereText, values } = buildWhereClause(filter);
    await query(`DELETE FROM otps WHERE id IN (SELECT id FROM otps ${whereText} LIMIT 1)`, values);
  },
};

export default Otp;
