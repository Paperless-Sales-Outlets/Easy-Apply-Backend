import { query, withTransaction, toCamelCase } from '../config/db.js';

export class CartInstance {
  constructor(data = {}) {
    Object.assign(this, toCamelCase(data));
    this.userId = this.userId || data.user_id || data.userId;
    this.items = Array.isArray(this.items) ? this.items : [];
    this.totalAmount = Number(this.totalAmount || 0);
  }

  calculateTotal() {
    this.totalAmount = this.items.reduce((total, item) => {
      const q = Number(item.quantity || 1);
      const p = Number(item.price || 0);
      item.subtotal = q * p;
      return total + item.subtotal;
    }, 0);
    return this.totalAmount;
  }

  addItem(product, quantity = 1) {
    const rawProdId = String(product.productId || product.id || product._id || '');
    const prodId = rawProdId.slice(0, 50);
    const price = Number(product.monthlyPrice || product.price || 0);
    const name = product.name || product.productName || 'Unknown Product';

    const existingIndex = this.items.findIndex(
      (item) => String(item.productId) === prodId
    );

    if (existingIndex !== -1) {
      this.items[existingIndex].quantity = Number(this.items[existingIndex].quantity || 0) + quantity;
      this.items[existingIndex].subtotal = this.items[existingIndex].quantity * price;
    } else {
      this.items.push({
        productId: prodId,
        productName: name,
        quantity,
        price,
        subtotal: quantity * price,
      });
    }

    this.calculateTotal();
    return this.save();
  }

  updateItemQuantity(productId, quantity) {
    const target = String(productId);
    const index = this.items.findIndex(
      (item) => String(item.productId) === target || String(item.id) === target
    );

    if (index === -1) {
      throw new Error('Item not found in cart');
    }

    this.items[index].quantity = quantity;
    this.items[index].subtotal = quantity * Number(this.items[index].price || 0);
    this.calculateTotal();
    return this.save();
  }

  removeItem(productId) {
    const target = String(productId);
    const index = this.items.findIndex(
      (item) => String(item.productId) === target || String(item.id) === target
    );

    if (index !== -1) {
      this.items.splice(index, 1);
      this.calculateTotal();
    }
    return this.save();
  }

  clearCart() {
    this.items = [];
    this.totalAmount = 0;
    return this.save();
  }

  async save() {
    this.calculateTotal();

    return await withTransaction(async (client) => {
      // 1. Upsert cart row
      let cartId = this.id || this._id;
      if (cartId) {
        const updated = await client.query(
          `UPDATE carts SET total_amount = $1, updated_at = NOW() WHERE id = $2`,
          [this.totalAmount, cartId]
        );
        // The row was removed since this cart was read (an old empty cart being
        // cleaned up): fall through and create it again.
        if (updated.rowCount === 0) cartId = null;
      }
      if (!cartId) {
        const cartRes = await client.query(
          `INSERT INTO carts (user_id, total_amount, created_at, updated_at)
           VALUES ($1, $2, NOW(), NOW())
           ON CONFLICT (user_id) DO UPDATE
           SET total_amount = EXCLUDED.total_amount, updated_at = NOW()
           RETURNING *`,
          [this.userId, this.totalAmount]
        );
        cartId = cartRes.rows[0].id;
        this.id = cartId;
        this._id = cartId;
      }

      // 2. Replace cart_items
      await client.query(`DELETE FROM cart_items WHERE cart_id = $1`, [cartId]);

      for (const item of this.items) {
        await client.query(
          `INSERT INTO cart_items (cart_id, product_id, product_name, quantity, price, subtotal, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
          [
            cartId,
            item.productId,
            item.productName,
            item.quantity,
            item.price,
            item.subtotal,
          ]
        );
      }

      return this;
    });
  }
}

/** CART_CLEANUP=off stops the scheduled removal of empty carts. */
export const isCartCleanupDisabled = () => String(process.env.CART_CLEANUP || '').toLowerCase() === 'off';

/** How long an empty cart is left alone before it may be removed. Default 7 days. */
export const emptyCartRetentionDays = () => {
  const days = Number(process.env.CART_EMPTY_RETENTION_DAYS);
  return Number.isFinite(days) && days >= 1 ? Math.floor(days) : 7;
};

const DELETE_BATCH = 500;
const MAX_BATCHES = 20;

const Cart = {
  /**
   * Removes carts that hold no items, total zero and have not changed for
   * `days` days. The conditions are repeated on the delete itself, so a cart
   * that gets an item (which refreshes updated_at) while this runs is skipped.
   * Returns how many were removed.
   */
  async deleteEmptyOlderThan(days) {
    const idle = `COALESCE(updated_at, created_at) < NOW() - make_interval(days => $1)
                  AND COALESCE(total_amount, 0) = 0
                  AND NOT EXISTS (SELECT 1 FROM cart_items ci WHERE ci.cart_id = carts.id)`;
    let removed = 0;
    for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
      const res = await query(
        `DELETE FROM carts
         WHERE id IN (SELECT id FROM carts WHERE ${idle} ORDER BY COALESCE(updated_at, created_at) LIMIT $2)
           AND ${idle}`,
        [days, DELETE_BATCH]
      );
      removed += res.rowCount;
      if (res.rowCount < DELETE_BATCH) break;
    }
    return removed;
  },

  findOne(filter = {}) {
    const userId = filter.userId || filter.user_id;
    const builder = {
      lean() {
        return this;
      },
      select() {
        return this;
      },
      sort() {
        return this;
      },
      populate() {
        return this;
      },
      async then(resolve, reject) {
        try {
          if (!userId) return resolve(null);

          const res = await query(
            `SELECT c.*, 
                    COALESCE(
                      json_agg(
                        json_build_object(
                          'id', ci.id,
                          '_id', ci.id,
                          'productId', ci.product_id,
                          'productName', ci.product_name,
                          'quantity', ci.quantity,
                          'price', ci.price,
                          'subtotal', ci.subtotal
                        )
                      ) FILTER (WHERE ci.id IS NOT NULL), '[]'::json
                    ) AS items
             FROM carts c
             LEFT JOIN cart_items ci ON ci.cart_id = c.id
             WHERE c.user_id = $1
             GROUP BY c.id`,
            [userId]
          );

          if (res.rows.length === 0) return resolve(null);
          return resolve(new CartInstance(res.rows[0]));
        } catch (err) {
          reject(err);
        }
      },
      catch(reject) {
        return this.then(null, reject);
      },
    };
    return builder;
  },

  async create(data) {
    const cart = new CartInstance(data);
    await cart.save();
    return cart;
  },

  async findOneAndDelete(filter = {}) {
    const userId = filter.userId;
    if (!userId) return null;
    const existing = await Cart.findOne({ userId });
    if (!existing) return null;
    await query(`DELETE FROM carts WHERE user_id = $1`, [userId]);
    return existing;
  },
};

export default Cart;
