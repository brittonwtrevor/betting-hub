const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateWebhookSecret, sealWebhookSecret, openWebhookSecret } = require('./webhook-secret.cjs');
const env = { TELEGRAM_CREDENTIALS_KEY: 'a'.repeat(64) };

test('outgoing secrets are encrypted with randomized authenticated ciphertext bound to their partner', () => {
  const secret = 'test-only-header-secret';
  const first = sealWebhookSecret(secret, 'sam', env);
  const second = sealWebhookSecret(secret, 'sam', env);
  assert.notEqual(first, second);
  assert.doesNotMatch(first, /test-only-header-secret/);
  assert.equal(openWebhookSecret(first, 'sam', env), secret);
  assert.throws(() => openWebhookSecret(first, 'other-partner', env), { webhookSafe: true });
  assert.throws(() => openWebhookSecret(first, 'sam', { TELEGRAM_CREDENTIALS_KEY: 'b'.repeat(64) }), { status: 503 });
  const modified = JSON.parse(first);
  modified.tag = Buffer.alloc(16).toString('base64');
  assert.throws(() => openWebhookSecret(modified, 'sam', env), { status: 503 });
  assert.equal(openWebhookSecret(null, 'sam', {}), '');
});

test('header secrets reject injection and invalid values without exposing them in errors', () => {
  for (const secret of ['', '   ', 'secret\r\nOther: injected', 'secret\n', 'secret\0', 'sécret', 'x'.repeat(1025), null, 123]) {
    assert.throws(() => validateWebhookSecret(secret), error => error.webhookSafe && !error.message.includes('injected'));
  }
  assert.equal(validateWebhookSecret('test-only-secret+=/'), 'test-only-secret+=/');
  assert.throws(() => sealWebhookSecret('test-only-secret', 'sam', {}), { status: 503, partnerSafe: true });
});
