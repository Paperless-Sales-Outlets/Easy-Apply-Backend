import { getSmsConfig } from './config.js';

/**
 * Normalizes Sri Lankan mobile numbers to E.164 (+94XXXXXXXXX).
 * Preserves non-Sri-Lankan international numbers starting with '+'.
 */
export function formatPhoneNumber(rawPhone) {
  const trimmed = String(rawPhone || '').trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('+') && !trimmed.startsWith('+94')) {
    return `+${trimmed.slice(1).replace(/\D/g, '')}`;
  }

  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';

  if (digits.startsWith('94') && digits.length === 11) {
    return `+${digits}`;
  }
  if (digits.startsWith('0') && digits.length === 10) {
    return `+94${digits.slice(1)}`;
  }
  if (digits.length === 9) {
    return `+94${digits}`;
  }
  return `+${digits}`;
}

/**
 * Sends an SMS via SMSGate REST API (Cloud or Local Android server).
 */
export async function sendSms({ phone, message, simNumber }) {
  const config = getSmsConfig();
  const rawList = Array.isArray(phone) ? phone : [phone];
  const phoneNumbers = rawList.map(formatPhoneNumber).filter(Boolean);

  if (phoneNumbers.length === 0) {
    const err = new Error('At least one valid phone number is required');
    err.statusCode = 400;
    throw err;
  }

  if (config.dryRun) {
    console.log(`📱 [SMS DRY-RUN] To: ${phoneNumbers.join(', ')} | Message: "${message}"`);
    return {
      dryRun: true,
      queued: true,
      phoneNumbers,
      message,
    };
  }

  const authHeader =
    'Basic ' + Buffer.from(`${config.username}:${config.password}`).toString('base64');

  const payload = {
    textMessage: { text: message },
    phoneNumbers,
    ...(simNumber !== undefined ? { simNumber } : {}),
  };

  const postToEndpoint = async (endpointUrl) => {
    try {
      return await fetch(endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: authHeader,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch (fetchErr) {
      const causeCode = fetchErr?.cause?.code;
      const err = new Error(
        causeCode ? `${fetchErr.message} (${causeCode})` : fetchErr.message
      );
      err.cause = fetchErr.cause;
      throw err;
    }
  };

  let response = await postToEndpoint(`${config.baseUrl}/messages`);

  // Local Wi-Fi server mode (http://<phone-ip>:8080) on some app versions uses /message
  if (response.status === 404 && !/\/message$/i.test(config.baseUrl)) {
    response = await postToEndpoint(`${config.baseUrl}/message`);
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      data.message || data.error || `SMS gateway responded with HTTP ${response.status}`
    );
    error.statusCode = response.status;
    error.details = data;
    throw error;
  }

  console.log(
    `📱 [SMS LIVE] Queued → ${phoneNumbers.join(', ')} (id: ${data.id || 'n/a'}, state: ${data.state || 'ok'})`
  );

  return data;
}
