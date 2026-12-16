const fs = require('node:fs/promises');
const { connectionOptions } = require('./publish-hockey-future-games.cjs');

const markets = {
  moneyline: ['HomeML', 'AwayML'],
  puckline: ['HomePuckLine', 'HomePuckLineOdds', 'AwayPuckLine', 'AwayPuckLineOdds'],
  total: ['Total', 'OverOdds', 'UnderOdds'],
};

function retainRecentQuotes(snapshot, previous) {
  const prices = new Map(snapshot.prices.map(row => [row.id, { ...row }]));
  const failed = new Set(snapshot.excluded_feeds);
  for (const old of previous) {
    if (old.start <= snapshot.published_at) continue;
    for (const [market, fields] of Object.entries(markets)) {
      const sourceKey = `${market}Source`;
      const quotedKey = `${market}QuotedAt`;
      const source = old[sourceKey]?.startsWith('Owl:') ? 'OwlsInsight' : old[sourceKey];
      if (!failed.has(source) || snapshot.published_at - old[quotedKey] >= 1800 ||
          prices.get(old.id)?.[sourceKey]) continue;
      const current = prices.get(old.id) || { id: old.id, league: old.league, start: old.start };
      current.start = Math.min(current.start, old.start);
      current[sourceKey] = old[sourceKey];
      current[quotedKey] = old[quotedKey];
      for (const field of fields) {
        current[field] = old[field];
        const american = `${field}American`;
        if (american in old) current[american] = old[american];
      }
      prices.set(old.id, current);
    }
  }
  return [...prices.values()];
}

async function publishLiveOdds(connection, snapshot) {
  await connection.query(`CREATE TABLE IF NOT EXISTS hub_hockey_live_odds (
    singleton TINYINT UNSIGNED NOT NULL PRIMARY KEY,
    published_at DOUBLE NOT NULL,
    run_id VARCHAR(36) NOT NULL,
    prices JSON NOT NULL
  ) ENGINE=InnoDB`);
  await connection.beginTransaction();
  try {
    const [[row]] = await connection.query(
      'SELECT published_at, prices FROM hub_hockey_live_odds WHERE singleton = 1 FOR UPDATE'
    );
    if (row && Number(row.published_at) >= snapshot.published_at) {
      await connection.commit();
      return null;
    }
    const previous = typeof row?.prices === 'string' ? JSON.parse(row.prices) : row?.prices || [];
    const prices = retainRecentQuotes(snapshot, previous);
    await connection.execute(`
      INSERT INTO hub_hockey_live_odds (singleton, published_at, run_id, prices)
      VALUES (1, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        run_id = VALUES(run_id), prices = VALUES(prices), published_at = VALUES(published_at)
    `, [snapshot.published_at, snapshot.run_id, JSON.stringify(prices)]);
    await connection.commit();
    return prices;
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}

async function main([file, modelRoot]) {
  const snapshot = JSON.parse(await fs.readFile(file, 'utf8'));
  if (!/^[0-9a-f-]{36}$/i.test(snapshot.run_id) ||
      !Number.isFinite(snapshot.published_at) || !Array.isArray(snapshot.prices)) {
    throw new Error('Invalid hockey odds snapshot.');
  }
  const options = connectionOptions(process.env, modelRoot);
  const connection = await require('mysql2/promise').createConnection(options);
  try {
    const prices = await publishLiveOdds(connection, snapshot);
    if (prices) console.log(`Published live hockey odds from ${snapshot.run_id}: ${prices.length} games, ${prices.filter(row => row.league === 'AHL').length} AHL.`);
  } finally { await connection.end(); }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(`Live hockey odds upload failed (${error.code || error.name}).`);
  process.exitCode = 1;
});
module.exports = { publishLiveOdds, retainRecentQuotes };
