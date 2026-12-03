const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPartnersService } = require('./partners.cjs');
const copy = value => structuredClone(value);
function fixture(options = {}) {
  let rows = {}, aliases = {}, payments = {}, fail = false;
  const db = {
    async query(sql) {
      if (sql.startsWith('CREATE')) return [[]];
      if (sql.startsWith('SHOW COLUMNS')) return [[{ Field: 'split_bps' }]];
      if (sql.includes('FROM hub_partner_aliases')) return [Object.entries(aliases).map(([legacy_id, partner_id]) => ({ legacy_id, partner_id }))];
      if (sql.includes('FROM hub_partner_payments')) return [Object.values(payments).map(copy)];
      return [Object.values(rows).map(copy)];
    },
    async execute(sql, p) {
      if (fail === true || fail && p?.[0] === fail) throw new Error('private-host password=secret');
      if (sql.startsWith('SELECT * FROM hub_partner_payments')) return [[payments[p[0]]].filter(Boolean).map(copy)];
      if (sql.startsWith('SELECT legacy_id FROM')) return [Object.entries(aliases).filter(([, partner]) => partner === p[0]).map(([legacy_id]) => ({ legacy_id }))];
      if (sql.startsWith('SELECT legacy_id')) return [[aliases[p[0]] ? { partner_id: aliases[p[0]] } : undefined].filter(Boolean)];
      if (sql.startsWith('SELECT')) return [[sql.includes('name_key =') ? Object.values(rows).find(row => row.name_key === p[0]) : rows[p[0]]].filter(Boolean).map(copy)];
      if (sql.startsWith('INSERT INTO hub_partner_aliases')) { aliases[p[0]] = p[1]; return [{}]; }
      if (sql.startsWith('INSERT INTO hub_partner_payments')) {
        const [id, direction, amount_cents, reference, recorded_at, partner_id] = p;
        if (!rows[partner_id]) return [{ affectedRows: 0 }];
        if (payments[id]) throw Object.assign(new Error('duplicate'), { code: 'ER_DUP_ENTRY' });
        payments[id] = { id, partner_id, direction, amount_cents, reference, recorded_at };
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT')) {
        const [id, name, name_key, telegram_channel, split_bps, created_at, updated_at, webhook_settings, webhook_token_hash, webhook_secret_encrypted] = p;
        if (rows[id] || Object.values(rows).some(row => row.name_key === name_key)) throw Object.assign(new Error('duplicate'), { code: 'ER_DUP_ENTRY' });
        rows[id] = { id, name, name_key, telegram_channel, split_bps, created_at, updated_at, webhook_settings, webhook_token_hash, webhook_secret_encrypted, revision: 1 };
      } else if (sql.startsWith('UPDATE')) {
        const [name, name_key, telegram_channel, split_bps, updated_at, webhook_settings, webhook_token_hash, webhook_secret_encrypted, id] = p;
        Object.assign(rows[id], { name, name_key, telegram_channel, split_bps, updated_at, webhook_settings, webhook_token_hash, webhook_secret_encrypted, revision: rows[id].revision + 1 });
      } else throw new Error(`Unexpected SQL: ${sql}`);
      return [{ affectedRows: 1 }];
    },
    async getConnection() {
      let snapshot;
      return { execute: db.execute, async beginTransaction() { snapshot = copy({ rows, aliases }); }, async commit() {},
        async rollback() { ({ rows, aliases } = snapshot); }, release() {} };
    }, async end() {},
  };
  const service = () => createPartnersService({ createPool: () => db, env: { LOL_DO_DB_HOST: 'test', LOL_DO_DB_USER: 'test', LOL_DO_DB_PASSWORD: 'test', LOL_DO_DB_NAME: 'test', ...options.env },
    now: () => new Date('2026-11-04T21:00:00.000Z'), makeId: () => 'new-id' });
  return { service: service(), restart: service, get rows() { return rows; }, fail: (value = true) => { fail = value; } };
}

test('partners and channel edits survive service restart with stable IDs and revision protection', async () => {
  const f = fixture();
  const partner = await f.service.add({ name: ' Trevor ', telegramChannel: 'https://t.me/trevor_partner' });
  assert.equal(partner.telegramChannel, '@trevor_partner');
  const saved = await f.restart().update(partner.id, { ...partner, telegramChannel: '-5550868176' });
  assert.equal(saved.id, partner.id);
  assert.equal(saved.revision, 2);
  assert.equal((await f.restart().list())[0].telegramChannel, '-5550868176');
  await assert.rejects(f.service.update(partner.id, partner), error => error.status === 409);
  await assert.rejects(f.service.add({ name: 'trevor' }), error => error.status === 409);
});

test('partner webhook settings persist, keys are shown once, and rotation and disable revoke access', async () => {
  const f = fixture();
  const webhook = { enabled: true, url: 'https://partner.example/bets', incomingEnabled: true, confirmationChannel: '@confirm_channel' };
  const partner = await f.service.add({ id: 'main', name: 'Sam', telegramChannel: '@sam_channel', webhook });
  assert.match(partner.webhookToken, /^[a-f0-9]{64}$/);
  const [saved] = await f.restart().list();
  assert.deepEqual(saved.webhook, webhook);
  assert.equal(saved.webhookToken, undefined);
  assert.equal(saved.webhookTokenConfigured, true);
  assert.equal((await f.restart().authenticateWebhook('main', partner.webhookToken)).id, 'main');
  await f.service.importLegacy({ partners: [{ id: 'legacy-sam', name: 'Sam' }] });
  assert.deepEqual((await f.service.authenticateWebhook('main', partner.webhookToken)).legacyIds, ['legacy-sam']);
  await assert.rejects(f.service.authenticateWebhook('main', 'bad'), { status: 401 });
  await assert.rejects(f.service.authenticateWebhook('missing', partner.webhookToken), { status: 401 });
  const edited = await f.service.update('main', { ...saved, telegramChannel: '@new_channel' });
  assert.deepEqual(edited.webhook, webhook);
  assert.equal(edited.webhookToken, undefined);
  const rotated = await f.service.update('main', { ...edited, rotateWebhookToken: true });
  await assert.rejects(f.service.authenticateWebhook('main', partner.webhookToken), { status: 401 });
  assert.equal((await f.service.authenticateWebhook('main', rotated.webhookToken)).id, 'main');
  await f.service.update('main', { ...rotated, webhook: { ...webhook, incomingEnabled: false } });
  await assert.rejects(f.service.authenticateWebhook('main', rotated.webhookToken), { status: 401 });
});

test('webhook settings reject unsafe URLs and require a destination before accepting incoming bets', async () => {
  const f = fixture();
  const webhook = { enabled: true, url: 'https://127.0.0.1/bets', incomingEnabled: false, confirmationChannel: '' };
  await assert.rejects(f.service.add({ name: 'Sam', webhook }), { status: 400 });
  await assert.rejects(f.service.add({ name: 'Sam', webhook: { ...webhook, enabled: false, url: '', incomingEnabled: true } }), { status: 400 });
  const partner = await f.service.add({ name: 'Sam', telegramChannel: '@sam_channel' });
  const enabled = await f.service.update(partner.id, { ...partner, webhook: { ...webhook, url: '', enabled: false, incomingEnabled: true } });
  assert.match(enabled.webhookToken, /^[a-f0-9]{64}$/);
  await assert.rejects(f.service.update(partner.id, { ...enabled, telegramChannel: '' }), { status: 400 });
});

test('outgoing secrets survive restarts encrypted, stay out of partner responses, and can be replaced or removed', async () => {
  const f = fixture({ env: { TELEGRAM_CREDENTIALS_KEY: 'a'.repeat(64) } });
  const webhook = { enabled: true, url: 'https://partner.example/bets', incomingEnabled: false, confirmationChannel: '' };
  const initial = await f.service.add({ id: 'sam', name: 'Sam', telegramChannel: '@sam_channel', webhook, webhookSecret: 'test-only-original-secret' });
  assert.equal(initial.webhookSecretConfigured, true);
  assert.equal(initial.webhookSecret, undefined);
  assert.equal(initial.webhook_secret_encrypted, undefined);
  assert.doesNotMatch(JSON.stringify(f.rows), /test-only-original-secret/);
  assert.doesNotMatch(JSON.stringify(await f.restart().list()), /test-only-original-secret|webhook_secret_encrypted/);
  assert.equal(await f.restart().getWebhookSecret('sam', webhook.url), 'test-only-original-secret');
  await assert.rejects(f.service.getWebhookSecret('sam', 'https://other.example/bets'), { status: 409 });
  const edited = await f.service.update('sam', { ...initial, splitPercent: 50 });
  assert.equal(await f.service.getWebhookSecret('sam', webhook.url), 'test-only-original-secret');
  const blank = await f.service.update('sam', { ...edited, webhookSecret: '' });
  assert.equal(await f.service.getWebhookSecret('sam', webhook.url), 'test-only-original-secret');
  const replaced = await f.service.update('sam', { ...blank, webhookSecret: 'test-only-replacement-secret' });
  assert.equal(await f.restart().getWebhookSecret('sam', webhook.url), 'test-only-replacement-secret');
  const removed = await f.service.update('sam', { ...replaced, clearWebhookSecret: true });
  assert.equal(removed.webhookSecretConfigured, false);
  assert.equal(await f.restart().getWebhookSecret('sam', webhook.url), '');
  for (const webhookSecret of ['test\r\nInjected: header', null, 'x'.repeat(1025)]) await assert.rejects(f.service.update('sam', { ...removed, webhookSecret }), { status: 400 });
});

test('adding an outgoing secret without the encryption key fails without changing partner settings', async () => {
  const f = fixture();
  const initial = await f.service.add({ id: 'sam', name: 'Sam' });
  await assert.rejects(f.service.update('sam', { ...initial, webhookSecret: 'test-only-secret' }), { status: 503 });
  assert.equal((await f.service.list())[0].revision, initial.revision);
  assert.equal((await f.service.list())[0].webhookSecretConfigured, false);
});

test('partner splits persist with decimal precision and retain archived partner IDs', async () => {
  const f = fixture();
  const initial = await f.service.add({ id: 'main', name: 'Sam' });
  assert.equal(initial.splitPercent, 100);
  const updated = await f.service.update(initial.id, { ...initial, splitPercent: '50.25' });
  await f.restart().importLegacy({ partners: [{ id: 'old', name: 'Sam', splitPercent: 10 }] });
  const [saved] = await f.restart().list();
  assert.equal(saved.splitPercent, 50.25);
  assert.deepEqual(saved.legacyIds, ['old']);
  const channelEdit = await f.service.update(initial.id, { name: 'Sam', telegramChannel: '@sam', revision: updated.revision });
  assert.equal(channelEdit.splitPercent, 50.25);
  for (const splitPercent of [-1, '100.01', '1.234', '', null]) {
    await assert.rejects(f.service.update(initial.id, { ...channelEdit, splitPercent }), { status: 400 });
  }
  const zero = await f.service.update(initial.id, { ...channelEdit, splitPercent: 0 });
  assert.equal(zero.splitPercent, 0);
  assert.equal((await f.restart().list())[0].splitPercent, 0);
});

test('payments persist across restarts, preserve cents, and can be retried without a duplicate', async () => {
  const f = fixture();
  const partner = await f.service.add({ name: 'Sam' });
  const input = { id: 'eaaeff15-68a1-4c09-a77a-1a17bc7f5609', partnerId: partner.id, direction: 'Sent', amount: '100.07', reference: ' transfer ' };
  const payment = await f.service.addPayment(input);
  assert.deepEqual(payment, {
    id: input.id, partnerId: input.partnerId, direction: 'Sent', amount: 100.07, reference: 'transfer',
    date: '2026-11-04T21:00:00.000Z', status: 'Complete',
  });
  assert.deepEqual(await f.restart().addPayment(input), payment);
  await assert.rejects(f.service.addPayment({ ...input, direction: 'Received' }), { status: 409 });
  await assert.rejects(f.service.addPayment({ ...input, partnerId: 'missing' }), { status: 404 });
  for (const amount of ['0', '-100', '10.005', '10000001', '1e2']) {
    await assert.rejects(f.service.addPayment({ ...input, amount }), { status: 400 });
  }
  assert.deepEqual(await f.restart().listPayments(), [payment]);
});

test('legacy import keeps IDs, is repeatable, and cannot restore an outdated browser channel', async () => {
  const f = fixture();
  const input = { partners: [{ id: 'local-old', name: 'Trevor', telegramChannel: '@old' }] };
  await f.service.importLegacy(input);
  const initial = (await f.service.list())[0];
  await f.service.update(initial.id, { ...initial, telegramChannel: '@new' });
  await f.restart().importLegacy(input);
  const [saved] = await f.service.list();
  assert.equal(saved.id, 'local-old');
  assert.equal(saved.telegramChannel, '@new');
  assert.equal(saved.revision, 2);
  await f.service.importLegacy({ partners: [{ id: 'other-browser-id', name: 'trevor', telegramChannel: '@outdated' }] });
  const records = await f.restart().list();
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].legacyIds, ['other-browser-id']);
  assert.equal(records[0].telegramChannel, '@new');
});

test('failed imports roll back, invalid input is rejected, and repeated creates are idempotent', async () => {
  const f = fixture();
  const input = { id: 'stable-id', name: 'Sam', telegramChannel: '@sam' };
  const first = await f.service.add(input);
  assert.deepEqual(await f.service.add(input), first);
  await assert.rejects(f.service.add({ ...input, telegramChannel: '@different' }), error => error.status === 409);
  for (const bad of [{ name: '' }, { name: 'X', telegramChannel: 'https://evil.test' }, { name: 'X', id: '../bad' }]) await assert.rejects(f.service.add(bad), error => error.status === 400);
  f.fail('another');
  await assert.rejects(f.service.importLegacy({ partners: [{ id: 'new', name: 'First' }, { id: 'another', name: 'Second' }] }));
  f.fail(false);
  assert.equal((await f.service.list()).length, 1);
  f.fail();
  await assert.rejects(f.service.add({ name: 'New' }));
});
