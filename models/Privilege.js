import { query, toCamelCase } from '../config/db.js';
import { buildWhereClause, createQueryBuilder, excludeDeleted, softDeleteById } from '../db/modelHelper.js';

export class PrivilegeInstance {
  constructor(data = {}) {
    Object.assign(this, toCamelCase(data));
  }

  async save() {
    const res = await query(
      `UPDATE privileges
       SET name = $1, description = $2, updated_at = NOW()
       WHERE id = $3
       RETURNING *`,
      [this.name, this.description, this.id || this._id]
    );
    if (res.rows.length > 0) {
      Object.assign(this, toCamelCase(res.rows[0]));
    }
    return this;
  }
}

const Privilege = {
  async findById(id) {
    if (!id) return null;
    const res = await query(
      `SELECT id, key, name, description, is_system, created_at, updated_at, deleted_at, deleted_by, deleted_by_name FROM privileges WHERE id = $1 AND deleted_at IS NULL`,
      [id]
    );
    return res.rows.length ? new PrivilegeInstance(res.rows[0]) : null;
  },

  async findOne(filter = {}) {
    const { whereText: rawWhere, values } = buildWhereClause(filter);
    const sql = `SELECT id, key, name, description, is_system, created_at, updated_at, deleted_at, deleted_by, deleted_by_name FROM privileges ${excludeDeleted('privileges', rawWhere)} LIMIT 1`;
    const res = await query(sql, values);
    return res.rows.length ? new PrivilegeInstance(res.rows[0]) : null;
  },

  find(filter = {}) {
    return createQueryBuilder({
      tableName: 'privileges',
      filter,
      ModelClass: PrivilegeInstance,
    });
  },

  async create(data) {
    const res = await query(
      `INSERT INTO privileges (key, name, description, is_system, created_at, updated_at)
       VALUES ($1, $2, $3, $4, NOW(), NOW())
       ON CONFLICT (key) WHERE deleted_at IS NULL DO UPDATE
       SET name = EXCLUDED.name, description = EXCLUDED.description, updated_at = NOW()
       RETURNING *`,
      [
        data.key.toLowerCase().trim(),
        data.name.trim(),
        data.description || '',
        Boolean(data.isSystem),
      ]
    );
    return new PrivilegeInstance(res.rows[0]);
  },

  async insertMany(items = []) {
    const results = [];
    for (const item of items) {
      results.push(await Privilege.create(item));
    }
    return results;
  },

  async findByIdAndUpdate(id, update = {}, options = {}) {
    const existing = await Privilege.findById(id);
    if (!existing) return null;
    const fields = update.$set || update;
    Object.assign(existing, fields);
    return await existing.save();
  },

  async findByIdAndDelete(id, deletedBy = null) {
    if (!id) return null;
    const existing = await Privilege.findById(id);
    if (!existing) return null;
    await softDeleteById('privileges', id, deletedBy); // hidden, not removed
    return existing;
  },
};

export default Privilege;
