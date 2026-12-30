// Default (demo) account seeding. Allowed only on a developer's own machine:
// NODE_ENV=development AND ALLOW_DEFAULT_SEEDING=true AND a local database.
// The database check matters because a developer .env can say "development"
// while pointing at the hosted database.

import bcrypt from 'bcryptjs';
import { passwordProblem } from './passwordPolicy.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Why default accounts may not be seeded, or null when they may. */
export function seedingBlockedReason(env = process.env) {
  if (env.NODE_ENV !== 'development') return 'NODE_ENV is not "development"';
  if (env.ALLOW_DEFAULT_SEEDING !== 'true') return 'ALLOW_DEFAULT_SEEDING is not "true"';
  let url;
  try {
    url = new URL(env.DATABASE_URL || 'postgresql://127.0.0.1:5432/paperlessoutlet');
  } catch {
    return 'DATABASE_URL cannot be read';
  }
  // ?host= overrides the address in the URL, so it is refused outright.
  if (!LOCAL_HOSTS.has(url.hostname) || url.searchParams.has('host')) return 'DATABASE_URL is not a local database';
  return null;
}

/** The developer's own seed password. There is deliberately no built-in default. */
export function getSeedPassword(env = process.env) {
  const problem = passwordProblem(env.SEED_DEFAULT_PASSWORD);
  if (problem) throw new Error(`SEED_DEFAULT_PASSWORD: ${problem}`);
  return env.SEED_DEFAULT_PASSWORD;
}

/** Creates the local demo Admin and Sales Officer. Returns false when seeding is not allowed. */
export async function seedDefaultAccounts(client, env = process.env, log = console.log) {
  const blocked = seedingBlockedReason(env);
  if (blocked) {
    log(`   Default accounts not seeded: ${blocked}.`);
    return false;
  }
  const hash = await bcrypt.hash(getSeedPassword(env), 10);

  await client.query(
    `INSERT INTO users (name, email, phone, role, permissions, is_active, password_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (email) WHERE deleted_at IS NULL DO NOTHING`,
    ['System Administrator', 'admin@slt.lk', '0770000000', 'admin', ['all'], true, hash]
  );

  // Sales Officer (Employee Number: 095756)
  const officerRes = await client.query(
    `INSERT INTO users (name, email, phone, role, employee_number, permissions, is_active, password_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (email) WHERE deleted_at IS NULL DO UPDATE SET employee_number = $5
     RETURNING id, employee_number`,
    ['Kavinda Jayasuriya', 'so@slt.lk', '0771234567', 'sales officer', '095756', ['sales_officer'], true, hash]
  );

  const officerId = officerRes.rows[0]?.id;
  if (officerId) {
    await client.query(
      `INSERT INTO sales_officer_qrs (officer_id, employee_number, tracking_token, qr_url, is_active)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (employee_number) WHERE deleted_at IS NULL DO NOTHING`,
      [officerId, '095756', 'SO-TOKEN-095756', 'http://localhost:5173/?ref=SO-TOKEN-095756', true]
    );
  }
  log('   ✔ Local demo accounts ready: admin@slt.lk and so@slt.lk (password: SEED_DEFAULT_PASSWORD).');
  return true;
}
