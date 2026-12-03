const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createWebhookDelivery, webhookUrl, publicAddress } = require('./webhook-delivery.cjs');

test('webhooks require public HTTPS targets and block private, mapped, and unusual IP spellings', () => {
  for (const url of ['http://example.com', 'https://localhost', 'https://service.local', 'https://user:pass@example.com',
    'https://example.com/#secret', 'https://127.1', 'https://2130706433', 'https://10.0.0.1', 'https://169.254.169.254',
    'https://[::1]', 'https://[::ffff:127.0.0.1]', 'https://[fd00::1]', 'https://[2002:7f00:1::]']) assert.throws(() => webhookUrl(url), { webhookSafe: true });
  assert.equal(webhookUrl('https://partner.example/bets'), 'https://partner.example/bets');
  assert.equal(publicAddress('8.8.8.8'), true);
  assert.equal(publicAddress('2606:4700:4700::1111'), true);
  assert.equal(publicAddress('100.100.100.200'), false);
});

test('resolves and pins public DNS, posts JSON with the delivery ID, and rejects redirects', async () => {
  const calls = [];
  let status = 204;
  const service = createWebhookDelivery({ lookup: async () => [{ address: '8.8.8.8', family: 4 }],
    request(url, options, callback) {
      const req = new EventEmitter();
      req.destroy = () => {};
      req.end = body => { calls.push({ url, options, body }); callback({ statusCode: status, destroy() {} }); };
      return req;
    } });
  const input = { url: 'https://partner.example/bets', deliveryId: 'delivery-1', payload: { betId: 'ABC123' } };
  await service.send(input);
  assert.equal(calls[0].options.headers['Idempotency-Key'], input.deliveryId);
  assert.equal(Object.hasOwn(calls[0].options.headers, 'X-Webhook-Secret'), false);
  assert.deepEqual(JSON.parse(calls[0].body), input.payload);
  calls[0].options.lookup('partner.example', {}, (error, address) => { assert.equal(error, null); assert.equal(address, '8.8.8.8'); });
  calls[0].options.lookup('partner.example', { all: true }, (error, addresses) => { assert.equal(error, null); assert.equal(addresses[0].address, '8.8.8.8'); });
  status = 302;
  await assert.rejects(service.send(input), { message: 'Webhook returned HTTP 302.' });
  assert.equal(calls.length, 2);
});

test('optional outgoing authentication is included only in the requested header and never the JSON body', async () => {
  const calls = [];
  const service = createWebhookDelivery({ lookup: async () => [{ address: '8.8.8.8', family: 4 }],
    request(url, options, callback) {
      const req = new EventEmitter();
      req.destroy = () => {};
      req.end = body => { calls.push({ options, body }); callback({ statusCode: 200, destroy() {} }); };
      return req;
    } });
  const input = { url: 'https://partner.example/bets', deliveryId: 'delivery-1', payload: { BETID: 'ABC123' }, secret: 'test-only-outgoing-secret' };
  await service.send(input);
  assert.equal(calls[0].options.headers['X-Webhook-Secret'], input.secret);
  assert.deepEqual(JSON.parse(calls[0].body), input.payload);
  assert.doesNotMatch(calls[0].body, /test-only-outgoing-secret/);
  await assert.rejects(service.send({ ...input, secret: 'test\r\nInjected: header' }), { webhookSafe: true });
  assert.equal(calls.length, 1);
});

test('mixed public/private DNS and raw network errors never send to private hosts or expose secrets', async () => {
  let called = false;
  const service = createWebhookDelivery({ lookup: async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }], request() { called = true; } });
  await assert.rejects(service.send({ url: 'https://partner.example/bets' }), { webhookSafe: true });
  assert.equal(called, false);
  const broken = createWebhookDelivery({ lookup: async () => { throw new Error('private-host password=secret'); } });
  await assert.rejects(broken.send({ url: 'https://partner.example/bets' }), error => error.webhookSafe && !/secret|private-host/.test(error.message));
});
