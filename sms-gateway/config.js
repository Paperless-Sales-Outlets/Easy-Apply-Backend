/**
 * Reads and validates SMS_* environment variables for SMSGate REST API.
 */
export function getSmsConfig() {
  const {
    SMS_GATEWAY_URL,
    SMS_USERNAME,
    SMS_PASSWORD,
    SMS_DRY_RUN,
    SMS_TIMEOUT_MS,
    NODE_ENV,
  } = process.env;

  // Default to dry-run during automated tests unless SMS_DRY_RUN is explicitly "false"
  const rawDryRun =
    SMS_DRY_RUN !== undefined
      ? String(SMS_DRY_RUN).trim().toLowerCase()
      : NODE_ENV === 'test'
        ? 'true'
        : 'false';
  const dryRun = rawDryRun === 'true';

  if (!dryRun && (!SMS_GATEWAY_URL || !SMS_USERNAME || !SMS_PASSWORD)) {
    throw new Error(
      'Missing SMS gateway config: set SMS_GATEWAY_URL, SMS_USERNAME, and SMS_PASSWORD in .env (or set SMS_DRY_RUN=true)'
    );
  }

  // Normalize trailing slashes and bare/extra-prefix cloud host URLs copied from the mobile app
  let baseUrl = String(SMS_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  baseUrl = baseUrl.replace(
    /^https:\/\/api\.sms-gate\.app(?::443)?(?:\/api\/3rdparty\/v1)?$/i,
    'https://api.sms-gate.app/3rdparty/v1'
  );

  const parsedTimeout = parseInt(SMS_TIMEOUT_MS || '25000', 10);
  const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 25000;

  return {
    baseUrl,
    username: String(SMS_USERNAME || '').trim(),
    password: String(SMS_PASSWORD || '').trim(),
    dryRun,
    timeoutMs,
  };
}

/**
 * Call once at server startup so missing live credentials fail loudly at boot.
 */
export function validateSmsConfigOnStartup() {
  if (process.env.NODE_ENV === 'test') return;
  const cfg = getSmsConfig();
  const mode = cfg.dryRun ? 'DRY-RUN (no live SMS calls)' : `LIVE (${cfg.baseUrl})`;
  console.log(`📱 SMS Gateway initialized in ${mode}`);
}
