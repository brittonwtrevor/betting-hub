const { test } = require('node:test');
const assert = require('node:assert/strict');
const { hasCadMarker, currencySnapshot, convertExtractedRisk, createCurrencyService } = require('./currency.cjs');
const { normalizeFields } = require('../src/features/bets/confirmationFields');
const receivedAt = '2026-12-04T17:00:00.000Z';
const fields = normalizeFields({ betId: 'LAV745', game: 'Laval vs Other', team: 'Total Goals', bet: 'Over 5.5', risk: 1000, odds: -110 });

test('only the exact CAD$ substring anywhere in the message changes the risk currency', () => {
  for (const text of ['LAV745 CAD$1000 -110', 'CAD$\nLAV745 $1000 -110', 'LAV745 $1000 -110 CAD$', 'prefixCAD$suffix']) {
    assert.equal(hasCadMarker(text), true);
    const message = { text, currencySnapshot: currencySnapshot(text, { cadUsdRate: 0.74, revision: 2 }, receivedAt) };
    assert.deepEqual(convertExtractedRisk(fields, message), { ...fields, risk: 740,
      originalCurrency: 'CAD', originalRisk: 1000, convertedRiskUsd: 740, conversionRate: 0.74,
      conversionRateRevision: 2, conversionLockedAt: receivedAt });
  }
  for (const text of ['LAV745 $1000 -110', 'LAV745 CAD $1000 -110', 'LAV745 cad$1000 -110', 'LAV745 CAD 1000 -110', 'LAV745 C$1000 -110', '']) {
    assert.equal(hasCadMarker(text), false);
    assert.equal(currencySnapshot(text, { cadUsdRate: 0.74 }, receivedAt), null);
    assert.equal(convertExtractedRisk(fields, { text, currencySnapshot: { conversionRate: 0.74 } }), fields);
  }
});

test('CAD risk rounds half cents once, leaves missing risk incomplete, and never falls back to USD for a missing rate', () => {
  const message = { text: 'CAD$', currencySnapshot: currencySnapshot('CAD$', { cadUsdRate: 0.75, revision: 1 }, receivedAt) };
  assert.equal(convertExtractedRisk({ ...fields, risk: 0.06 }, message).risk, 0.05);
  assert.equal(convertExtractedRisk({ ...fields, risk: 12.34 }, message).risk, 9.26);
  assert.equal(convertExtractedRisk({ ...fields, risk: null }, message).complete, false);
  for (const conversionRate of [null, 0, -0.74, 'bad']) {
    assert.throws(() => convertExtractedRisk(fields, { ...message, currencySnapshot: { conversionRate } }), /No CAD→USD rate/);
  }
  assert.throws(() => convertExtractedRisk(fields, { text: 'CAD$' }), /No CAD→USD rate/);
  assert.throws(() => convertExtractedRisk({ ...fields, risk: 0.01 }, { ...message, currencySnapshot: { conversionRate: 0.000001 } }), /Risk must be greater/);
});

test('manual settings persist across service instances and reject invalid rates and stale saves', async () => {
  let row = { cad_usd_rate: null, revision: 1, updated_at: null };
  const pool = {
    async query(sql) { return sql.startsWith('SELECT') ? [[{ ...row }]] : [[]]; },
    async execute(sql, [rate, updatedAt, revision]) {
      if (revision !== row.revision) return [{ affectedRows: 0 }];
      row = { cad_usd_rate: rate, updated_at: updatedAt, revision: revision + 1 };
      return [{ affectedRows: 1 }];
    }, async end() {},
  };
  const service = () => createCurrencyService({ createPool: () => pool,
    env: { LOL_DO_DB_HOST: 'test', LOL_DO_DB_USER: 'test', LOL_DO_DB_PASSWORD: 'test', LOL_DO_DB_NAME: 'test' }, now: () => new Date(receivedAt) });
  const first = service();
  assert.deepEqual(await first.settings(), { cadUsdRate: null, revision: 1, updatedAt: null });
  assert.equal((await first.snapshot('CAD$', receivedAt)).conversionRate, null);
  for (const rate of [null, '', 0, -1, 'NaN', 'Infinity', '1e-2', '0.1234567', '1000000']) {
    await assert.rejects(first.save({ cadUsdRate: rate, revision: 1 }), { status: 400 });
  }
  await assert.rejects(first.save({ cadUsdRate: 0.74 }), { status: 400 });
  await first.save({ cadUsdRate: '.74', revision: 1 });
  const locked = await first.snapshot('CAD$', receivedAt);
  assert.equal(locked.conversionRate, 0.74);
  assert.deepEqual(await service().settings(), { cadUsdRate: 0.74, revision: 2, updatedAt: receivedAt });
  await assert.rejects(first.save({ cadUsdRate: 0.8, revision: 1 }), { status: 409 });
  await first.save({ cadUsdRate: '0.800001', revision: 2 });
  assert.equal(locked.conversionRate, 0.74);
  assert.equal((await first.snapshot('CAD$', receivedAt)).conversionRate, 0.800001);
});
