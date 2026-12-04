const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const path = require('node:path');
const { createHandler } = require('./index.cjs');
const auth = 'Basic ' + Buffer.from('test-user:test-password').toString('base64');
function fixture(currencyService) {
  const handler = createHandler({ username: 'test-user', password: 'test-password', directory: path.join(__dirname, '..', 'public'), currencyService });
  return async (options = {}) => {
    const req = Readable.from([options.raw ?? JSON.stringify(options.body || {})]);
    Object.assign(req, { url: '/api/currency-conversion', method: options.method || 'GET', socket: {}, headers: {
      authorization: auth, 'x-forwarded-proto': 'https', 'x-betting-hub': 'currency-conversion', 'content-type': 'application/json', ...options.headers,
    } });
    const result = {};
    await handler(req, { writeHead(status, headers) { result.status = status; result.headers = headers; }, end(body) { result.body = body?.toString() || ''; } });
    return result;
  };
}

test('currency settings use the app login, HTTPS and same-site JSON write protection', async () => {
  const writes = [];
  const settings = { cadUsdRate: 0.74, revision: 2 };
  const request = fixture({ settings: async () => settings, save: async body => { writes.push(body); return body; } });
  assert.equal((await request({ headers: { authorization: '' } })).status, 401);
  assert.equal((await request({ headers: { 'x-forwarded-proto': 'http' } })).status, 426);
  assert.deepEqual(JSON.parse((await request()).body), { settings });
  assert.equal((await request({ method: 'HEAD' })).body, '');
  assert.equal((await request({ method: 'POST' })).status, 405);
  for (const [headers, status] of [[{ 'x-betting-hub': '' }, 403], [{ 'sec-fetch-site': 'cross-site' }, 403], [{ 'content-type': 'text/plain' }, 415]]) {
    assert.equal((await request({ method: 'PATCH', headers })).status, status);
  }
  assert.equal((await request({ method: 'PATCH', raw: '{' })).status, 400);
  assert.equal((await request({ method: 'PATCH', raw: 'x'.repeat(4097) })).status, 413);
  assert.equal(writes.length, 0);
  const body = { cadUsdRate: '0.735', revision: 2 };
  assert.equal((await request({ method: 'PATCH', body })).status, 200);
  assert.deepEqual(writes, [body]);
  const failed = fixture({ settings: async () => { throw new Error('private-host password=secret'); } });
  assert.doesNotMatch((await failed()).body, /private-host|secret/);
  const stale = fixture({ save: async () => { throw Object.assign(new Error('Refresh before saving.'), { currencySafe: true, status: 409 }); } });
  assert.equal((await stale({ method: 'PATCH', body })).status, 409);
});
