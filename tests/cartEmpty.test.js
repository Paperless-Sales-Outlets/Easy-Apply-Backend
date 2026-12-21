// Empty-cart handling. No database: pool.query is replaced, and the cart
// model's reads and writes are stubbed so the test can see who creates a cart.
process.env.NODE_ENV = 'test';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { pool, setDbConnectedForTest } from '../config/db.js';
import Cart, { CartInstance } from '../models/Cart.js';
import * as cartService from '../services/cartService.js';
import { runEmptyCartCleanup, startEmptyCartCleanupScheduler } from '../services/cartCleanupService.js';
import { enterMaintenance, leaveMaintenance } from '../services/backup/maintenance.js';

let sql;
let failWith;
let deleteBatches; // rowCount answered to successive cart deletes
beforeEach(() => {
  sql = [];
  failWith = null;
  deleteBatches = [0];
  delete process.env.CART_CLEANUP; // a developer .env may have switched these
  delete process.env.CART_EMPTY_RETENTION_DAYS;
  setDbConnectedForTest(true);
});

pool.query = async (text, params = []) => {
  sql.push({ text, params });
  if (failWith) throw new Error(failWith);
  if (/FROM products/i.test(text)) {
    return { rows: [{ id: 'p1', product_id: 'p1', name: 'Fibre', monthly_price: 4490, status: 'active', available_quantity: 50 }] };
  }
  if (/^\s*DELETE FROM carts/i.test(text)) return { rows: [], rowCount: deleteBatches.shift() ?? 0 };
  return { rows: [], rowCount: 0 };
};

// What the cart model would do, recorded instead of written.
let stored; // userId -> CartInstance
let created;
let saves;
beforeEach(() => {
  stored = new Map();
  created = [];
  saves = 0;
});
Cart.findOne = ({ userId }) => ({ lean() { return this; }, then: (resolve) => resolve(stored.get(userId) || null) });
Cart.create = async (data) => {
  const cart = new CartInstance(data);
  created.push(data.userId);
  stored.set(data.userId, cart);
  return cart;
};
CartInstance.prototype.save = async function save() { saves += 1; this.calculateTotal(); stored.set(this.userId, this); return this; };

test('opening, removing from or clearing a missing cart creates nothing', async () => {
  const opened = await cartService.getCart('s1');
  const removed = await cartService.removeItemFromCart('s1', 'p1');
  const cleared = await cartService.clearCart('s1');
  for (const cart of [opened, removed, cleared]) assert.deepEqual(cart, { userId: 's1', items: [], totalAmount: 0 });
  assert.equal(created.length, 0);
  assert.equal(saves, 0);
});

test('the first product creates the cart, later products reuse it', async () => {
  await cartService.addItemToCart('s1', 'p1', 1);
  assert.deepEqual(created, ['s1']);
  await cartService.addItemToCart('s1', 'p1', 2);
  await cartService.addItemToCart('s1', 'p1', 1);
  assert.deepEqual(created, ['s1'], 'a second cart was created');
  assert.equal(stored.get('s1').items.length, 1);
  assert.equal(stored.get('s1').items[0].quantity, 4);
});

test('a rejected add creates no cart', async () => {
  await assert.rejects(cartService.addItemToCart('s1', 'p1', 0), /whole number/);
  await assert.rejects(cartService.addItemToCart('s1', 'p1', 'x'), /whole number/);
  assert.equal(created.length, 0);
});

test('removing the last product and clearing keep working on a real cart', async () => {
  await cartService.addItemToCart('s1', 'p1', 1);
  const afterRemove = await cartService.removeItemFromCart('s1', 'p1');
  assert.equal(afterRemove.items.length, 0);
  await cartService.addItemToCart('s1', 'p1', 2);
  await cartService.clearCart('s1');
  assert.equal(stored.get('s1').items.length, 0);
  assert.deepEqual(created, ['s1']);
});

test('cleanup only targets item-less, zero-total carts idle for the retention period', async () => {
  const removed = await Cart.deleteEmptyOlderThan(7);
  assert.equal(removed, 0);
  const { text, params } = sql.find((q) => /DELETE FROM carts/.test(q.text));
  assert.equal(params[0], 7);
  assert.match(text, /NOT EXISTS \(SELECT 1 FROM cart_items/);
  assert.match(text, /total_amount, 0\) = 0/);
  assert.match(text, /NOW\(\) - make_interval\(days => \$1\)/);
  assert.equal((text.match(/NOT EXISTS/g) || []).length, 2, 'conditions must be repeated on the delete itself');
});

test('cleanup deletes in batches and stops when a batch is not full', async () => {
  deleteBatches = [500, 500, 120, 99];
  assert.equal(await Cart.deleteEmptyOlderThan(7), 1120);
  assert.equal(sql.filter((q) => /DELETE FROM carts/.test(q.text)).length, 3);
});

test('retention days come from the environment, never below one day', async () => {
  process.env.CART_EMPTY_RETENTION_DAYS = '30';
  await runEmptyCartCleanup();
  assert.equal(sql.at(-1).params[0], 30);
  for (const bad of ['0', '-5', 'abc', '']) {
    process.env.CART_EMPTY_RETENTION_DAYS = bad;
    await runEmptyCartCleanup();
    assert.equal(sql.at(-1).params[0], 7);
  }
});

async function quietly(fn) {
  const { log, error } = console;
  const lines = [];
  console.log = console.error = (...args) => lines.push(args.join(' '));
  try {
    return { value: await fn(), output: lines.join('\n') };
  } finally {
    Object.assign(console, { log, error });
  }
}

test('cleanup reports counts, never throws, and waits while the database is down or restoring', async () => {
  deleteBatches = [3];
  const ran = await quietly(runEmptyCartCleanup);
  assert.equal(ran.value, 3);
  assert.match(ran.output, /removed 3 empty cart/);

  sql = [];
  setDbConnectedForTest(false);
  assert.equal(await runEmptyCartCleanup(), null);
  setDbConnectedForTest(true);
  enterMaintenance();
  assert.equal(await runEmptyCartCleanup(), null);
  leaveMaintenance();
  assert.equal(sql.length, 0, 'cleanup queried while it should have waited');

  failWith = 'timeout';
  assert.equal((await quietly(runEmptyCartCleanup)).value, null);
});

test('the scheduler runs, survives a failure, can be switched off, and does not hold the process open', async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const { log, error } = console;
  console.log = console.error = () => {};
  let timer;
  try {
    failWith = 'timeout';
    timer = startEmptyCartCleanupScheduler(20, 5);
    await wait(60);
    failWith = null;
    deleteBatches = [2];
    sql = [];
    await wait(60);
    assert.ok(sql.some((q) => /DELETE FROM carts/.test(q.text)), 'did not run again after a failure');
    assert.equal(timer.hasRef(), false);

    process.env.CART_CLEANUP = 'off';
    assert.equal(startEmptyCartCleanupScheduler(), null);
  } finally {
    clearInterval(timer);
    Object.assign(console, { log, error });
  }
});
