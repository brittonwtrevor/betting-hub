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
  const success = await service.send(input);
  assert.equal(success.diagnostic.httpStatus, 204);
  assert.equal(success.diagnostic.selectedAddress, '8.8.8.8');
  assert.equal(calls[0].options.headers['Idempotency-Key'], input.deliveryId);
  assert.equal(Object.hasOwn(calls[0].options.headers, 'X-Webhook-Secret'), false);
  assert.deepEqual(JSON.parse(calls[0].body), input.payload);
  calls[0].options.lookup('partner.example', {}, (error, address) => { assert.equal(error, null); assert.equal(address, '8.8.8.8'); });
  calls[0].options.lookup('partner.example', { all: true }, (error, addresses) => { assert.equal(error, null); assert.equal(addresses[0].address, '8.8.8.8'); });
  status = 302;
  await assert.rejects(service.send(input), error => {
    assert.equal(error.message, 'Webhook returned HTTP 302.');
    assert.equal(error.diagnostic.code, 'HTTP_302');
    assert.equal(error.diagnostic.stage, 'http');
    assert.equal(error.diagnostic.httpStatus, 302);
    return true;
  });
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

test('DNS failures keep native codes, syscall, errno and timing without exposing arbitrary exception details', async () => {
  let time = 100, requested = false;
  const service = createWebhookDelivery({ clock: () => time, lookup: async () => {
    time = 137;
    throw Object.assign(new Error('private-host password=secret payload=bet-content'), { code: 'ENOTFOUND', errno: -3008, syscall: 'getaddrinfo',
      headers: { 'X-Webhook-Secret': 'test-only-secret' }, stack: 'private stack trace' });
  }, request() { requested = true; } });
  await assert.rejects(service.send({ url: 'https://partner.example/private-path?token=secret', secret: 'test-only-secret', payload: { text: 'bet-content' } }), error => {
    assert.deepEqual(error.diagnostic, { stage: 'dns', code: 'ENOTFOUND', hostname: 'partner.example', elapsedMs: 37,
      dnsElapsedMs: 37, port: 443, syscall: 'getaddrinfo', errno: -3008, secretConfigured: true });
    assert.match(error.message, /ENOTFOUND/);
    assert.doesNotMatch(JSON.stringify({ message: error.message, diagnostic: error.diagnostic }), /private-host|password|bet-content|test-only-secret|private stack|private-path|token=/);
    return true;
  });
  assert.equal(requested, false);
  const temporary = createWebhookDelivery({ lookup: async () => { throw Object.assign(new Error('temporary'), { code: 'EAI_AGAIN' }); } });
  await assert.rejects(temporary.send({ url: 'https://partner.example' }), error => error.diagnostic.code === 'EAI_AGAIN');
});

test('DNS timeout is distinguishable from a failed lookup and never starts a POST', async () => {
  let requested = false;
  const service = createWebhookDelivery({ dnsTimeoutMs: 5, lookup: () => new Promise(() => {}), request() { requested = true; } });
  await assert.rejects(service.send({ url: 'https://partner.example' }), error => {
    assert.equal(error.diagnostic.stage, 'dns');
    assert.equal(error.diagnostic.code, 'DNS_TIMEOUT');
    assert.equal(error.diagnostic.timeoutMs, 5);
    assert.match(error.message, /timed out after 5 ms/);
    return true;
  });
  assert.equal(requested, false);
});

test('connection, TLS, and request errors retain their actual stage and safe native code', async () => {
  for (const [stage, code, syscall] of [['connect', 'ECONNREFUSED', 'connect'], ['tls', 'ERR_TLS_CERT_ALTNAME_INVALID', undefined], ['request', 'ECONNRESET', 'read']]) {
    const service = createWebhookDelivery({ lookup: async () => [{ address: '8.8.8.8', family: 4 }], request() {
      const req = new EventEmitter();
      req.destroy = () => {};
      req.end = () => {
        const socket = new EventEmitter(); req.emit('socket', socket);
        if (stage !== 'connect') socket.emit('connect');
        if (stage === 'request') socket.emit('secureConnect');
        req.emit('error', Object.assign(new Error('secret request details'), { code, syscall }));
      };
      return req;
    } });
    await assert.rejects(service.send({ url: 'https://partner.example/bets', deliveryId: 'delivery-1', payload: {} }), error => {
      assert.equal(error.diagnostic.stage, stage);
      assert.equal(error.diagnostic.code, code);
      assert.equal(error.diagnostic.selectedAddress, '8.8.8.8');
      assert.doesNotMatch(error.message, /secret request details/);
      return true;
    });
  }
});

test('request timeout records the active stage and destroys the pending connection', async () => {
  let destroyed = false;
  const service = createWebhookDelivery({ requestTimeoutMs: 5, lookup: async () => [{ address: '8.8.8.8', family: 4 }], request() {
    const req = new EventEmitter();
    req.destroy = () => { destroyed = true; };
    req.end = () => { const socket = new EventEmitter(); req.emit('socket', socket); socket.emit('connect'); };
    return req;
  } });
  await assert.rejects(service.send({ url: 'https://partner.example', payload: {}, deliveryId: 'delivery-1' }), error => {
    assert.equal(error.diagnostic.stage, 'tls');
    assert.equal(error.diagnostic.code, 'REQUEST_TIMEOUT');
    assert.equal(error.diagnostic.timeoutMs, 5);
    return true;
  });
  assert.equal(destroyed, true);
});
