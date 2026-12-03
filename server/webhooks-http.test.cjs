const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const path = require('node:path');
const { createHandler } = require('./index.cjs');
const token = 'a'.repeat(64);
const endpoint = '/api/webhooks/partners/sam/confirms';
function fixture(overrides = {}) {
  const calls = [];
  const handler = createHandler({ username: 'user', password: 'password', directory: path.join(__dirname, '..', 'public'),
    partnersService: { async authenticateWebhook(id, key) {
      if (id !== 'sam' || key !== token) throw Object.assign(new Error('Invalid credentials'), { status: 401, partnerSafe: true });
      return { id, name: 'Sam' };
    } }, confirmsService: { async submitWebhook(partner, body) { calls.push({ partner, body }); return { sourceId: 'saved', duplicate: false, status: 'pending' }; } }, ...overrides });
  return { calls, async request(url = endpoint, options = {}) {
    const req = Readable.from([options.raw ?? JSON.stringify(options.body || { submissionId: 'fill-1', betId: 'ABC123', text: 'ML $100 -110', partnerName: 'Sam' })]);
    Object.assign(req, { url, method: options.method || 'POST', socket: {}, headers: { authorization: `Bearer ${token}`, 'x-forwarded-proto': 'https', 'content-type': 'application/json', ...options.headers } });
    const result = {};
    await handler(req, { writeHead(status, headers) { result.status = status; result.headers = headers; }, end(body) { result.body = body?.toString() || ''; } });
    return result;
  } };
}
test('only the incoming endpoint accepts partner-scoped bearer authentication over HTTPS', async () => {
  const f = fixture();
  assert.equal((await f.request()).status, 202);
  assert.equal(f.calls[0].partner.id, 'sam');
  assert.equal(f.calls[0].body.partnerName, 'Sam');
  for (const authorization of ['', 'Bearer wrong', `Basic ${Buffer.from('user:password').toString('base64')}`, `Bearer ${'b'.repeat(64)}`]) assert.equal((await f.request(endpoint, { headers: { authorization } })).status, 401);
  assert.equal((await f.request('/api/webhooks/partners/other/confirms')).status, 401);
  assert.equal((await f.request('/api/partners', { method: 'GET' })).status, 401);
  assert.equal((await f.request('/api/confirms', { method: 'GET' })).status, 401);
  assert.equal((await f.request(endpoint, { headers: { 'x-forwarded-proto': 'http' } })).status, 426);
  assert.equal((await f.request(endpoint, { method: 'GET' })).status, 405);
  assert.equal(f.calls.length, 1);
});
test('validates bounded JSON, reports duplicates, and never exposes storage errors', async () => {
  const f = fixture();
  assert.equal((await f.request(endpoint, { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await f.request(endpoint, { raw: '{' })).status, 400);
  assert.equal((await f.request(endpoint, { raw: 'x'.repeat(32769) })).status, 413);
  const duplicate = fixture({ confirmsService: { async submitWebhook() { return { sourceId: 'saved', duplicate: true, status: 'parsed' }; } } });
  assert.equal((await duplicate.request()).status, 200);
  const broken = fixture({ confirmsService: { async submitWebhook() { throw new Error('private-host password=secret'); } } });
  const result = await broken.request();
  assert.equal(result.status, 503);
  assert.doesNotMatch(result.body, /private-host|secret/);
});
test('bounds accepted request rate without invoking AI or confirmation storage again', async () => {
  const f = fixture();
  for (let i = 0; i < 60; i++) assert.equal((await f.request()).status, 202);
  assert.equal((await f.request()).status, 429);
  assert.equal(f.calls.length, 60);
});
