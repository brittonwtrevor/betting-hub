const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');

const fail = (message, status = 400) => Object.assign(new Error(message), { status, partnerSafe: true, webhookSafe: true });
function validateWebhookSecret(value) {
  if (typeof value !== 'string' || value.length > 1024 || !value.trim() || !/^[\x20-\x7e]+$/.test(value)) {
    throw fail('Enter an outgoing webhook secret of 1–1,024 printable ASCII characters without line breaks.');
  }
  return value;
}
function key(env) {
  if (!/^[a-fA-F0-9]{64}$/.test(env.TELEGRAM_CREDENTIALS_KEY || '')) {
    throw fail('Set TELEGRAM_CREDENTIALS_KEY to a 64-character hex key in the server runtime environment to save outgoing webhook secrets.', 503);
  }
  return Buffer.from(env.TELEGRAM_CREDENTIALS_KEY, 'hex');
}
const aad = partnerId => Buffer.from(`betting-hub:webhook-secret:v1:${partnerId}`);
function sealWebhookSecret(value, partnerId, env) {
  validateWebhookSecret(value);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(env), iv);
  cipher.setAAD(aad(partnerId));
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
}
function openWebhookSecret(value, partnerId, env) {
  if (!value) return '';
  const encryptionKey = key(env);
  try {
    const sealed = typeof value === 'string' ? JSON.parse(value) : value;
    if (sealed.v !== 1) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(sealed.iv, 'base64'));
    decipher.setAAD(aad(partnerId));
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
    return validateWebhookSecret(Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8'));
  } catch { throw fail('Unable to unlock the outgoing webhook secret. Restore the original TELEGRAM_CREDENTIALS_KEY or replace the saved secret.', 503); }
}
module.exports = { validateWebhookSecret, sealWebhookSecret, openWebhookSecret };
