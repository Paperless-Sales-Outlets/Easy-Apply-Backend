import { isDbConnected } from '../config/db.js';
import Cart, { isCartCleanupDisabled, emptyCartRetentionDays } from '../models/Cart.js';
import { getMaintenance } from './backup/maintenance.js';

// Removes old empty carts: no items, zero total and untouched for
// CART_EMPTY_RETENTION_DAYS (default 7). A cart holding any product is never
// removed. Logs counts only.

const INTERVAL_MS = 6 * 60 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 60 * 1000;

/** One cleanup pass. Never throws; returns the number removed, or null if it did not run. */
export async function runEmptyCartCleanup() {
  // A restore is replacing the database, or it is unreachable: try again next time.
  if (getMaintenance() || !isDbConnected()) return null;
  try {
    const removed = await Cart.deleteEmptyOlderThan(emptyCartRetentionDays());
    if (removed) console.log(`[carts] removed ${removed} empty cart(s) idle for ${emptyCartRetentionDays()}+ days`);
    return removed;
  } catch (err) {
    console.error('[carts] empty cart cleanup failed:', err.message);
    return null;
  }
}

/** Starts the scheduled cleanup. Set CART_CLEANUP=off to disable. */
export function startEmptyCartCleanupScheduler(intervalMs = INTERVAL_MS, firstRunDelayMs = FIRST_RUN_DELAY_MS) {
  if (isCartCleanupDisabled()) {
    console.log('[carts] empty cart cleanup is switched off (CART_CLEANUP=off)');
    return null;
  }
  setTimeout(runEmptyCartCleanup, firstRunDelayMs).unref?.();
  const timer = setInterval(runEmptyCartCleanup, intervalMs);
  timer.unref?.();
  console.log(`[carts] empty cart cleanup running every ${Math.round(intervalMs / 3600000)} h`);
  return timer;
}
