import { query, toCamelCase } from '../config/db.js';
import { createQueryBuilder, createFindOneQueryBuilder, softDeleteById } from '../db/modelHelper.js';

export class StaffRoleInstance {
  constructor(data = {}) {
    Object.assign(this, toCamelCase(data));
  }

  async save() {
    const res = await query(
      `UPDATE staff_roles
       SET name = $1, description = $2, permissions = $3, is_system = $4, updated_at = NOW()
       WHERE id = $5
       RETURNING *`,
      [
        this.name,
        this.description || '',
        Array.isArray(this.permissions) ? this.permissions : [],
        Boolean(this.isSystem),
        this.id || this._id,
      ]
    );
    if (res.rows.length > 0) {
      Object.assign(this, toCamelCase(res.rows[0]));
    }
    return this;
  }
}

const StaffRole = {
  async findById(id) {
    if (!id) return null;
    const res = await query(
      `SELECT id, name, description, permissions, is_system, created_at, updated_at, deleted_at, deleted_by, deleted_by_name FROM staff_roles WHERE id = $1 AND deleted_at IS NULL`,
      [id]
    );
    return res.rows.length ? new StaffRoleInstance(res.rows[0]) : null;
  },

  findOne(filter = {}) {
    return createFindOneQueryBuilder({
      tableName: 'staff_roles',
      filter,
      ModelClass: StaffRoleInstance,
    });
  },

  find(filter = {}) {
    return createQueryBuilder({
      tableName: 'staff_roles',
      filter,
      ModelClass: StaffRoleInstance,
    });
  },

  async create(data) {
    const res = await query(
      `INSERT INTO staff_roles (name, description, permissions, is_system, created_at, updated_at)
       VALUES ($1, $2, $3, $4, NOW(), NOW())
       RETURNING *`,
      [
        data.name ? data.name.trim() : '',
        data.description || '',
        Array.isArray(data.permissions) ? data.permissions : [],
        Boolean(data.isSystem),
      ]
    );
    return new StaffRoleInstance(res.rows[0]);
  },

  async findByIdAndUpdate(id, update = {}, options = {}) {
    const existing = await StaffRole.findById(id);
    if (!existing) return null;
    const fields = update.$set || update;
    Object.assign(existing, fields);
    return await existing.save();
  },

  async findByIdAndDelete(id, deletedBy = null) {
    if (!id) return null;
    const existing = await StaffRole.findById(id);
    if (!existing) return null;
    await softDeleteById('staff_roles', id, deletedBy); // hidden, not removed
    return existing;
  },
};

export default StaffRole;
