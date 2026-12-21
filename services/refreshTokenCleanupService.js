import { isDbConnected } from '../config/db.js';
import RefreshToken, { isCleanupDisabled } from '../models/RefreshToken.js';
import { getMaintenance } from './backup/maintenance.js';

// Removes refresh tokens past their expiry. They can no longer be used (the JWT
// has expired too), so live sessions are never touched. Logs counts only.

const INTERVAL_MS = 60 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 30 * 1000;

/** One cleanup pass. Never throws; returns the number removed, or null if it did not run. */
export async function runRefreshTokenCleanup() {
  // A restore is replacing the database, or it is unreachable: try again next time.
  if (getMaintenance() || !isDbConnected()) return null;
  try {
    const removed = await RefreshToken.deleteExpired();
    if (removed) console.log(`[refresh-tokens] removed ${removed} expired token(s)`);
    return removed;
  } catch (err) {
    console.error('[refresh-tokens] cleanup failed:', err.message);
    return null;
  }
}

/** Starts the hourly cleanup. Set REFRESH_TOKEN_CLEANUP=off to disable. */
export function startRefreshTokenCleanupScheduler(intervalMs = INTERVAL_MS, firstRunDelayMs = FIRST_RUN_DELAY_MS) {
  if (isCleanupDisabled()) {
    console.log('[refresh-tokens] scheduled cleanup is switched off (REFRESH_TOKEN_CLEANUP=off)');
    return null;
  }
  setTimeout(runRefreshTokenCleanup, firstRunDelayMs).unref?.();
  const timer = setInterval(runRefreshTokenCleanup, intervalMs);
  timer.unref?.();
  console.log(`[refresh-tokens] expired token cleanup running every ${Math.round(intervalMs / 60000)} min`);
  return timer;
}
