const { test } = require('node:test');
const assert = require('node:assert/strict');
const { errorCode, sanitizeWebhookDiagnostic } = require('./webhook-diagnostics.cjs');

test('diagnostic logs allow only safe explicit fields and native codes', () => {
  const result = sanitizeWebhookDiagnostic({ stage: 'dns', code: 'ENOTFOUND', hostname: 'partner.example', elapsedMs: 25.4,
    errno: -3008, syscall: 'getaddrinfo', port: 443, secretConfigured: true,
    url: 'https://partner.example/secret-path?secret=test-only-secret', secret: 'test-only-secret',
    headers: { 'X-Webhook-Secret': 'test-only-secret' }, body: { bet: 'private bet' }, message: 'private exception', stack: 'private stack' });
  assert.deepEqual(result, { stage: 'dns', code: 'ENOTFOUND', hostname: 'partner.example', elapsedMs: 25,
    port: 443, syscall: 'getaddrinfo', errno: -3008, secretConfigured: true });
  assert.doesNotMatch(JSON.stringify(result), /secret-path|test-only-secret|private/);
  assert.equal(errorCode({ code: 'test-only-secret' }, 'NETWORK_ERROR'), 'NETWORK_ERROR');
  assert.deepEqual(sanitizeWebhookDiagnostic({ stage: 'private', code: 'test-only-secret', hostname: 'https://private.example/secret', errno: 'private', syscall: 'private' }),
    { stage: 'unknown', code: 'INTERNAL_ERROR' });
  assert.deepEqual(sanitizeWebhookDiagnostic(null), { stage: 'unknown', code: 'INTERNAL_ERROR' });
});
