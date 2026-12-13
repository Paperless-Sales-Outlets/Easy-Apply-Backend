import bcrypt from 'bcryptjs';
import { query, toCamelCase, withTransaction } from '../config/db.js';
import {
  buildWhereClause,
  excludeDeleted,
  formatColumnOrPath,
  createQueryBuilder,
  createFindOneQueryBuilder,
  createFindByIdQueryBuilder,
} from '../db/modelHelper.js';

export class UserInstance {
  constructor(data = {}) {
    Object.assign(this, toCamelCase(data));
    if (this.passwordHash && !this.password) {
      this.password = this.passwordHash;
    }
  }

  async matchPassword(enteredPassword) {
    const hash = this.passwordHash || this.password;
    if (!hash) return false;
    return await bcrypt.compare(enteredPassword, hash);
  }

  async save() {
    let hash = this.passwordHash || this.password;
    if (this._passwordModified && this.password) {
      const salt = await bcrypt.genSalt(10);
      hash = await bcrypt.hash(this.password, salt);
      this.passwordHash = hash;
      this._passwordModified = false;
    }

    const res = await query(
      `UPDATE users
       SET name = $1, email = $2, phone = $3, nic = $4, role = $5,
           employee_number = $6, permissions = $7, is_active = $8,
           password_hash = $9, updated_at = NOW()
       WHERE id = $10
       RETURNING *`,
      [
        this.name,
        this.email ? this.email.toLowerCase().trim() : null,
        this.phone || null,
        this.nic || this.NIC || null,
        this.role,
        this.employeeNumber || null,
        this.permissions || [],
        this.isActive !== false,
        hash,
        this.id || this._id,
      ]
    );

    if (res.rows.length > 0) {
      Object.assign(this, toCamelCase(res.rows[0]));
    }
    return this;
  }
}

const User = {
  findById(id) {
    return createFindByIdQueryBuilder({
      tableName: 'users',
      id,
      ModelClass: UserInstance,
    });
  },

  findOne(filter = {}) {
    return createFindOneQueryBuilder({
      tableName: 'users',
      filter,
      ModelClass: UserInstance,
    });
  },

  find(filter = {}) {
    return createQueryBuilder({
      tableName: 'users',
      filter,
      ModelClass: UserInstance,
    });
  },

  async create(data) {
    let passwordHash = data.password || data.passwordHash || null;
    if (passwordHash && !passwordHash.startsWith('$2')) {
      const salt = await bcrypt.genSalt(10);
      passwordHash = await bcrypt.hash(passwordHash, salt);
    }

    const email = data.email ? data.email.toLowerCase().trim() : null;
    const phone = data.phone ? data.phone.trim() : null;
    const nic = data.NIC || data.nic ? (data.NIC || data.nic).toUpperCase().trim() : null;
    const employeeNumber = data.employeeNumber ? data.employeeNumber.trim() : null;

    const res = await query(
      `INSERT INTO users (name, email, phone, nic, role, employee_number, permissions, is_active, password_hash, created_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), NOW())
       RETURNING *`,
      [
        data.name ? data.name.trim() : '',
        email,
        phone,
        nic,
        data.role,
        employeeNumber,
        Array.isArray(data.permissions) ? data.permissions : [],
        data.isActive !== false,
        passwordHash,
        data.createdBy || null,
      ]
    );

    return new UserInstance(res.rows[0]);
  },

  async countDocuments(filter = {}) {
    return createQueryBuilder({
      tableName: 'users',
      filter,
      countQuery: true,
    });
  },

  async findByIdAndUpdate(id, update = {}, options = {}) {
    const existing = await User.findById(id);
    if (!existing) return null;

    // Handle $set operator or plain object
    const fields = update.$set || update;
    for (const [k, v] of Object.entries(fields)) {
      if (k === 'password') {
        existing.password = v;
        existing._passwordModified = true;
      } else {
        existing[k] = v;
      }
    }

    return await existing.save();
  },

  async updateMany(filter = {}, update = {}) {
    const entries = Object.entries(update.$set || update);
    const assignments = entries.map(([key], i) => `${formatColumnOrPath(key)} = $${i + 1}`);
    const { whereText: rawWhere, values } = buildWhereClause(filter, entries.length + 1);
    const whereText = excludeDeleted('users', rawWhere);
    const res = await query(
      `UPDATE users SET ${assignments.join(', ')}, updated_at = NOW() ${whereText}`,
      [...entries.map(([, value]) => value), ...values]
    );
    return { modifiedCount: res.rowCount };
  },

  // Soft delete: the account is hidden (deleted_at set), never removed. Its
  // passkeys and sales QR code are hidden with it, so the person can no longer
  // sign in and their old tracking links stop working. Name kept for callers.
  // deletedBy = { id, name } of whoever deleted it (see deleterOf in modelHelper).
  async findByIdAndDelete(id, deletedBy = null) {
    if (!id) return null;
    const existing = await User.findById(id);
    if (!existing) return null;
    const who = [deletedBy?.id || null, deletedBy?.name || null];
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE users SET deleted_at = NOW(), deleted_by = $2, deleted_by_name = $3 WHERE id = $1 AND deleted_at IS NULL`,
        [id, ...who]
      );
      await client.query(
        `UPDATE passkeys SET deleted_at = NOW(), deleted_by = $2, deleted_by_name = $3 WHERE user_id = $1 AND deleted_at IS NULL`,
        [id, ...who]
      );
      await client.query(
        `UPDATE sales_officer_qrs SET deleted_at = NOW(), is_active = FALSE, deleted_by = $2, deleted_by_name = $3
         WHERE officer_id = $1 AND deleted_at IS NULL`,
        [id, ...who]
      );
    });
    return existing;
  },

  // Support for aggregate (used in roles counting)
  async aggregate(pipeline = []) {
    // Pipeline match role in [roles] -> group by role
    if (pipeline.length >= 2 && pipeline[0].$match && pipeline[1].$group) {
      const roles = pipeline[0].$match?.role?.$in || [];
      const res = await query(
        `SELECT role as "_id", COUNT(*)::int as count 
         FROM users 
         WHERE role = ANY($1) AND deleted_at IS NULL
         GROUP BY role`,
        [roles]
      );
      return res.rows;
    }
    return [];
  },
};

export default User;
