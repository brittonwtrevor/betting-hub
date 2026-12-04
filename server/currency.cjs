const { mysqlOptions } = require('./lol.cjs');
const { normalizeFields } = require('../src/features/bets/confirmationFields');
const fail = (message, status = 400) => Object.assign(new Error(message), { status, currencySafe: true, confirmSafe: true });
const hasCadMarker = text => typeof text === 'string' && text.includes('CAD$');

function rateMicros(value) {
  if (!/^(?:\d{1,6}(?:\.\d{1,6})?|\.\d{1,6})$/.test(String(value))) return null;
  const [whole, fraction = ''] = String(value).split('.');
  const micros = Number(whole) * 1000000 + Number(fraction.padEnd(6, '0'));
  return micros > 0 ? micros : null;
}

function currencySnapshot(text, settings, receivedAt) {
  if (!hasCadMarker(text)) return null;
  return { originalCurrency: 'CAD', conversionRate: settings?.cadUsdRate ?? null,
    conversionRateRevision: settings?.revision ?? null, conversionLockedAt: receivedAt };
}

function requireCurrencyRate(message) {
  if (!hasCadMarker(message.text)) return;
  if (rateMicros(message.currencySnapshot?.conversionRate) == null) {
    throw fail('No CAD→USD rate was saved when this message arrived. Enter the risk in USD manually in Confirms.');
  }
}

function convertExtractedRisk(fields, message) {
  if (!hasCadMarker(message.text)) return fields;
  requireCurrencyRate(message);
  const snapshot = message.currencySnapshot;
  // Integer arithmetic rounds once to USD cents, including exact half-cent ties.
  const cents = fields.risk == null ? null : BigInt(Math.round(fields.risk * 100));
  const micros = BigInt(rateMicros(snapshot.conversionRate));
  const usd = cents == null ? null : Number((cents * micros + 500000n) / 1000000n) / 100;
  return { ...normalizeFields({ ...fields, risk: usd }),
    originalCurrency: 'CAD', originalRisk: fields.risk, convertedRiskUsd: usd,
    conversionRate: snapshot.conversionRate, conversionRateRevision: snapshot.conversionRateRevision,
    conversionLockedAt: snapshot.conversionLockedAt };
}

function conversionFields(fields) {
  if (fields?.originalCurrency !== 'CAD') return {};
  return Object.fromEntries(['originalCurrency', 'originalRisk', 'convertedRiskUsd', 'conversionRate',
    'conversionRateRevision', 'conversionLockedAt'].map(key => [key, fields[key] ?? null]));
}

function createCurrencyService({ env = process.env, createPool, now = () => new Date() } = {}) {
  let pool, schema;
  async function database() {
    if (!pool) pool = (createPool || require('mysql2/promise').createPool)(mysqlOptions(env));
    if (!schema) schema = (async () => {
      await pool.query('CREATE TABLE IF NOT EXISTS hub_currency_settings (' +
        'id TINYINT PRIMARY KEY, cad_usd_rate DECIMAL(12,6) NULL, revision INT NOT NULL DEFAULT 1, updated_at VARCHAR(24) NULL' +
        ') ENGINE=InnoDB');
      await pool.query('INSERT IGNORE INTO hub_currency_settings (id) VALUES (1)');
    })().catch(error => { schema = null; throw error; });
    await schema;
    return pool;
  }
  async function settings() {
    const db = await database();
    const [[row]] = await db.query('SELECT cad_usd_rate, revision, updated_at FROM hub_currency_settings WHERE id = 1');
    return { cadUsdRate: row.cad_usd_rate == null ? null : Number(row.cad_usd_rate), revision: row.revision, updatedAt: row.updated_at };
  }
  return {
    settings,
    async snapshot(text, receivedAt) {
      return currencySnapshot(text, hasCadMarker(text) ? await settings() : null, receivedAt);
    },
    async save(input) {
      const micros = rateMicros(input?.cadUsdRate);
      if (micros == null) throw fail('Enter a positive USD value for 1 CAD, with up to six decimal places.');
      if (!Number.isInteger(input?.revision) || input.revision < 1) throw fail('Refresh Currency Conversion before saving.');
      const db = await database();
      const updatedAt = now().toISOString();
      const rate = (micros / 1000000).toFixed(6);
      const [result] = await db.execute('UPDATE hub_currency_settings SET cad_usd_rate = ?, revision = revision + 1, updated_at = ? WHERE id = 1 AND revision = ?',
        [rate, updatedAt, input.revision]);
      if (!result.affectedRows) throw fail('The conversion rate changed on another screen. Refresh before saving.', 409);
      return { cadUsdRate: Number(rate), revision: input.revision + 1, updatedAt };
    },
    async close() { if (pool) await pool.end(); },
  };
}

module.exports = { createCurrencyService, hasCadMarker, currencySnapshot, requireCurrencyRate, convertExtractedRisk, conversionFields, rateMicros };
