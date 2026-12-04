const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createConfirmNotifications, notificationText, failureText } = require('./confirm-notifications.cjs');
const bet = { betId: 'HAN187', game: 'Hanwha Life Esports vs Bilibili Gaming', team: 'Hanwha Life Esports', bet: 'Moneyline',
  risk: 500, odds: -110, rawResponse: 'HAN187 HLE ML $500 -110', partnerName: 'Trevor', bettorName: 'Luke', betDate: '2026-11-03', gameAt: '2026-11-05T00:00:00.000Z', telegramBotId: '1', telegramChatId: '-5550868176', complete: true, grade: 'WIN', pl: 454.55 };

function fixture() {
  const jobs = {}, sent = [];
  let time = new Date('2026-11-04T22:00:00.000Z'), failure, acquired = 1, deleted = false;
  const source = { status: 'error', updateId: 42 };
  const db = {
    async execute(sql, p = []) {
      if (sql.includes('GET_LOCK')) return [[{ acquired }]];
      if (sql.includes('RELEASE_LOCK')) return [[{}]];
      if (sql.startsWith('INSERT')) {
        const [id, bet_row_id, bet_revision, source_id, bot_id, chat_id, kind, payload, created_at, updated_at] = p;
        jobs[id] ||= { id, bet_row_id, bet_revision, source_id, bot_id, chat_id, kind, payload, created_at, updated_at, status: 'pending', attempts: 0, retry_at_ms: 0 };
      } else if (sql.startsWith('SELECT n.*')) return [Object.values(jobs).filter(job => job.status === 'pending' || job.status === 'error' && job.attempts < 3 && job.retry_at_ms <= p[0])
        .sort((a, b) => a.bet_revision - b.bet_revision).map(job => ({ ...job,
          bet_payload: job.bet_row_id ? { deletedAt: deleted ? 'deleted' : null } : null,
          source_status: source.status, source_update_id: source.updateId }))];
      else if (sql.startsWith('SELECT COUNT')) return [[{ n: Object.values(jobs).filter(job => job.bet_row_id === p[0] && job.bet_revision < p[1]
        && (['pending', 'sending'].includes(job.status) || job.status === 'error' && job.attempts < 3)).length }]];
      else if (sql.includes("status = 'uncertain'")) {
        for (const job of Object.values(jobs)) if (job.status === 'sending') Object.assign(job, { status: 'uncertain', last_error: p[0] });
      } else if (sql.includes("status = 'cancelled'")) jobs[p[1]].status = 'cancelled';
      else if (sql.includes("status = 'sending'")) Object.assign(jobs[p[1]], { status: 'sending', attempts: jobs[p[1]].attempts + 1 });
      else if (sql.includes("status = 'sent'")) Object.assign(jobs[p[2]], { status: 'sent', telegram_message_id: p[0] });
      else if (sql.includes('status = ?')) Object.assign(jobs[p[4]], { status: p[0], last_error: p[1], retry_at_ms: p[2] });
      else throw new Error(`Unexpected SQL: ${sql}`);
      return [{ affectedRows: 1 }];
    }, release() {}, destroy() {},
  };
  const pool = { async getConnection() { return db; } };
  const telegramService = { async sendMessage(input) { sent.push(input); if (failure) throw failure; return { message: { messageId: sent.length } }; } };
  const make = () => createConfirmNotifications({ telegramService, now: () => time, logger: { error() {} } });
  return { db, pool, jobs, sent, source, make, notifications: make(), advance() { time = new Date(time.getTime() + 60001); },
    fail(error) { failure = error; }, lock(value) { acquired = value; }, deleteBet() { deleted = true; } };
}

const failedSource = { message: { botId: '1', chatId: '-5550868176', updateId: 42, candidateBetIds: ['HAN187'] } };

test('failure alerts identify the submission and give corrective steps without exposing parser errors', () => {
  assert.match(failureText(failedSource.message, 'parse'), /Bet ID: HAN187\n.*couldn't parse.*No bet was logged.*selection, risk amount, and odds/);
  assert.match(failureText(failedSource.message, 'unmatched', ['BAD999']), /Bet ID: BAD999\n.*couldn't match.*not logged.*check the Bet ID/);
});

test('source failure alerts send without a bet row and are deduplicated across retries and restarts', async () => {
  const f = fixture();
  await f.notifications.enqueueFailure(f.db, 'source', 1, failedSource, 'parse');
  await f.notifications.enqueueFailure(f.db, 'source', 2, failedSource, 'parse');
  assert.equal(Object.keys(f.jobs).length, 1);
  assert.equal(Object.values(f.jobs)[0].bet_row_id, null);
  await f.notifications.flush(f.pool);
  await f.make().flush(f.pool);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].chatId, '-5550868176');
  assert.equal(f.sent[0].expectedBotId, '1');
  assert.match(f.sent[0].text, /couldn't parse/);
});

test('failure delivery retries safely and drops warnings resolved or superseded before sending', async () => {
  const f = fixture();
  await f.notifications.enqueueFailure(f.db, 'source', 1, failedSource, 'parse');
  f.fail(Object.assign(new Error('Rejected'), { telegramSafe: true }));
  await f.notifications.flush(f.pool);
  await f.notifications.flush(f.pool);
  assert.equal(f.sent.length, 1);
  f.advance(); f.fail(null);
  await f.make().flush(f.pool);
  assert.equal(f.sent.length, 2);
  for (const changes of [{ status: 'parsed' }, { status: 'manual' }, { updateId: 43 }]) {
    const resolved = fixture();
    await resolved.notifications.enqueueFailure(resolved.db, 'source', 1, failedSource, 'parse');
    Object.assign(resolved.source, changes);
    await resolved.notifications.flush(resolved.pool);
    assert.equal(resolved.sent.length, 0);
    assert.equal(Object.values(resolved.jobs)[0].status, 'cancelled');
  }
});

test('an AI retry in progress does not cancel an undelivered warning for the same submission', async () => {
  for (const status of ['pending', 'processing']) {
    const f = fixture();
    await f.notifications.enqueueFailure(f.db, 'source', 1, failedSource, 'parse');
    f.source.status = status;
    await f.notifications.flush(f.pool);
    assert.equal(f.sent.length, 1);
  }
});

test('notification schema upgrades existing outboxes to support warnings without a bet row', async () => {
  const sql = [];
  await createConfirmNotifications().ensure({ async query(statement) {
    sql.push(statement);
    if (statement.includes("LIKE 'chat_id'")) return [[{ Type: 'varchar(200)', Null: 'NO' }]];
    if (statement.includes("LIKE 'bet_row_id'")) return [[{ Type: 'varchar(36)', Null: 'NO' }]];
    return [[]];
  } });
  assert.ok(sql.includes('ALTER TABLE hub_confirm_notifications MODIFY bet_row_id VARCHAR(36) NULL'));
});

test('webhook parsing failures use the configured confirmation destination', async () => {
  const f = fixture(); f.source.updateId = null;
  await f.notifications.enqueueFailure(f.db, 'webhook-source', 1, {
    message: { source: 'webhook', betIds: ['HAN187'] }, notificationBotId: '7', notificationChatId: '@confirmation_channel',
  }, 'parse');
  await f.notifications.flush(f.pool);
  assert.equal(f.sent[0].chatId, '@confirmation_channel');
  assert.equal(f.sent[0].expectedBotId, '7');
});

test('logged receipts identify the bet, match, parsed terms, and original partner text', () => {
  const rawResponse = 'HAN187 HLE ML\n$100 at +188';
  assert.equal(notificationText('logged', { ...bet, risk: 100, odds: 188, rawResponse }),
    'BetID: HAN187\nMatch: Hanwha Life Esports vs Bilibili Gaming\nBet: Hanwha Life Esports Moneyline\nRisk: $100.00\nOdds: +188\n\nPartner text:\nHAN187 HLE ML\n$100 at +188\n\nBet was logged 🎯');
  assert.doesNotMatch(notificationText('logged', bet), /Bettor|Luke|Trevor/);
  assert.equal(notificationText('logged', { ...bet, betId: 'LAV745', game: 'Laval vs Montreal', team: 'Total Goals',
    bet: 'Total goals over 5.5', sport: 'hockey', complete: false, risk: null, odds: null,
    rawResponse: 'LAV745 Over 5.5 goals' }),
  'BetID: LAV745\nMatch: Laval vs Montreal\nBet: Total goals over 5.5\nRisk: Not provided\nOdds: Not provided\n\nPartner text:\nLAV745 Over 5.5 goals\n\nBet was logged; some details need review in Confirms 🎯');
  assert.match(notificationText('logged', { ...bet, betId: '', game: '', rawResponse: '' }),
    /^BetID: Not provided\nMatch: Not provided\n/);
  for (const rawResponse of [null, undefined, '', ' \n ']) {
    assert.match(notificationText('logged', { ...bet, rawResponse }), /Partner text:\nNot provided\n\nBet was logged 🎯$/);
  }
});

test('long partner text fits Telegram while keeping bet details, review status, and the saved text intact', () => {
  const input = { ...bet, game: 'G'.repeat(400), team: 'T'.repeat(200), bet: 'B'.repeat(300), complete: false,
    rawResponse: '🎯'.repeat(8000) };
  const receipt = notificationText('logged', input);
  assert.ok(receipt.length <= 4096);
  assert.ok(receipt.startsWith(`BetID: HAN187\nMatch: ${input.game}\nBet: ${input.team} ${input.bet}\nRisk: $500.00\nOdds: -110\n`));
  assert.match(receipt, /\n… \[truncated; full text in Confirms\]\n\nBet was logged; some details need review in Confirms 🎯$/);
  assert.doesNotMatch(receipt, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  assert.equal(input.rawResponse, '🎯'.repeat(8000));
});

test('CAD receipts show both currencies and the locked rate while respecting the Telegram length limit', () => {
  const input = { ...bet, risk: 740, originalCurrency: 'CAD', originalRisk: 1000, conversionRate: 0.74,
    rawResponse: 'CAD$' + '🎯'.repeat(8000) };
  const receipt = notificationText('logged', input);
  assert.match(receipt, /Risk: US\$740\.00\nOriginal risk: CAD\$1,000\.00\nConversion: 1 CAD = US\$0\.740000\nOdds: -110/);
  assert.ok(receipt.length <= 4096);
  assert.match(receipt, /Bet was logged 🎯$/);
  assert.equal(input.originalRisk, 1000);
});

test('grade receipts include the BetID, Eastern game date, and match; deletion receipts stay compact', () => {
  assert.doesNotMatch(notificationText('delete', bet), /\n|Bettor|Luke|Trevor|HAN187|Bilibili|2026-11-04/);
  assert.match(notificationText('grade', bet), /^BetID: HAN187 · Game Date \(ET\): 2026-11-04\nMatch: Hanwha Life Esports vs Bilibili Gaming\n/);
  assert.match(notificationText('grade', bet), /was graded WIN with net P\/L of \+\$454.55\. ✅$/);
  assert.equal(notificationText('grade', { ...bet, risk: 1, grade: 'LOSS', pl: -1 }),
    'BetID: HAN187 · Game Date (ET): 2026-11-04\nMatch: Hanwha Life Esports vs Bilibili Gaming\nHanwha Life Esports Moneyline, risking $1.00 at -110, was graded LOSS with net P/L of -$1.00. ❌');
  assert.doesNotMatch(notificationText('grade', bet), /Bettor|Luke|Trevor|2026-11-03|2026-11-05/);
  for (const [grade, pl, text] of [['LOSS', -500, '-$500.00'], ['VOID', 0, '$0.00'], ['PARTRETURN', -25, '-$25.00']]) {
    assert.ok(notificationText('grade', { ...bet, grade, pl }).includes(`was graded ${grade} with net P/L of ${text}.`));
  }
  assert.match(notificationText('grade', { ...bet, grade: 'UNGRADED', pl: null }), /is now ungraded with net P\/L pending\./);
  assert.equal(notificationText('grade', { ...bet, betId: 'GEN336', game: 'Gen.G vs LYON', team: 'Gen.G', bet: 'Map 1', risk: 250, odds: 100, partnerName: 'trevor_partner', grade: 'VOID', pl: 0 }),
    'BetID: GEN336 · Game Date (ET): 2026-11-04\nMatch: Gen.G vs LYON\nGen.G Map 1, risking $250.00 at +100, was graded VOID with net P/L of $0.00.');
  for (const gameAt of [null, '', 'invalid']) assert.match(notificationText('grade', { ...bet, gameAt }), /^BetID: HAN187 · Game Date \(ET\): Not provided\n/);
  assert.equal(notificationText('grade', { ...bet, game: 'Boston Univ. vs Harvard Univ.', team: 'Total Goals', bet: 'Total goals over 5.5', sport: 'hockey', risk: 625, odds: -108, pl: 578.70 }),
    'BetID: HAN187 · Game Date (ET): 2026-11-04\nMatch: Boston Univ. vs Harvard Univ.\nTotal goals over 5.5, risking $625.00 at -108, was graded WIN with net P/L of +$578.70. ✅');
  assert.equal(notificationText('delete', { ...bet, team: 'Gen.G', bet: 'Map 1', risk: 250, odds: 100 }),
    'Gen.G Map 1, risking $250.00 at +100, was deleted from the bet log. 🗑');
  assert.doesNotMatch(notificationText('delete', bet), /\n|Bettor|Luke|graded/);
});

test('one receipt per saved revision sends to the original bot/chat and survives restart without resending', async () => {
  const f = fixture();
  for (let i = 0; i < 2; i++) await f.notifications.enqueue(f.db, 'source', 'bet-1', 1, 'logged', bet);
  await f.notifications.enqueue(f.db, 'source', 'bet-1', 2, 'grade', bet);
  assert.equal(Object.keys(f.jobs).length, 2);
  await f.notifications.flush(f.pool);
  await f.make().flush(f.pool);
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[0].chatId, '-5550868176');
  assert.equal(f.sent[0].expectedBotId, '1');
  assert.equal(f.sent[0].text, notificationText('logged', bet));
  assert.match(f.sent[0].text, /was logged 🎯$/);
  assert.match(f.sent[1].text, /was graded WIN/);
  assert.ok(Object.values(f.jobs).every(job => job.status === 'sent'));
});

test('webhook receipts use their configured Telegram destination and bot without a Telegram source message', async () => {
  const f = fixture();
  await f.notifications.enqueue(f.db, 'source', 'webhook-bet', 1, 'logged', { ...bet, telegramBotId: null, telegramChatId: null,
    notificationBotId: '7', notificationChatId: '@confirmation_channel' });
  await f.notifications.flush(f.pool);
  assert.equal(f.sent[0].chatId, '@confirmation_channel');
  assert.equal(f.sent[0].expectedBotId, '7');
  assert.equal(f.sent[0].text, notificationText('logged', bet));
  assert.match(f.sent[0].text, /was logged 🎯$/);
});

test('confirmed rejections back off and retry, while timeouts and interrupted sends never resend automatically', async () => {
  const f = fixture();
  await f.notifications.enqueue(f.db, 'source', 'bet-1', 1, 'logged', bet);
  f.fail(Object.assign(new Error('Bot cannot access chat.'), { telegramSafe: true }));
  await f.notifications.flush(f.pool);
  await f.notifications.flush(f.pool);
  assert.equal(f.sent.length, 1);
  f.advance(); f.fail(null);
  await f.make().flush(f.pool);
  assert.equal(f.sent.length, 2);
  assert.equal(Object.values(f.jobs)[0].status, 'sent');

  await f.notifications.enqueue(f.db, 'source', 'bet-1', 2, 'grade', bet);
  f.fail(Object.assign(new Error('Timeout'), { deliveryUncertain: true }));
  await f.notifications.flush(f.pool);
  f.advance(); await f.make().flush(f.pool);
  assert.equal(f.sent.length, 3);
  assert.equal(Object.values(f.jobs)[1].status, 'uncertain');
  await f.notifications.enqueue(f.db, 'source', 'bet-2', 1, 'logged', bet);
  Object.values(f.jobs).at(-1).status = 'sending';
  await f.make().flush(f.pool);
  assert.equal(Object.values(f.jobs).at(-1).status, 'uncertain');
  assert.equal(f.sent.length, 3);
});

test('deleted bets and competing workers do not send receipts', async () => {
  const f = fixture(); await f.notifications.enqueue(f.db, 'source', 'bet-1', 1, 'logged', bet);
  f.lock(0); await f.notifications.flush(f.pool);
  assert.equal(f.sent.length, 0);
  f.lock(1); f.deleteBet(); await f.notifications.flush(f.pool);
  assert.equal(Object.values(f.jobs)[0].status, 'cancelled');
  assert.equal(f.sent.length, 0);
});

test('a deleted bet sends its deletion notice once while obsolete log/grade receipts are cancelled', async () => {
  const f = fixture();
  await f.notifications.enqueue(f.db, 'source', 'bet-1', 1, 'logged', bet);
  await f.notifications.enqueue(f.db, 'source', 'bet-1', 2, 'grade', bet);
  await f.notifications.enqueue(f.db, 'source', 'bet-1', 3, 'delete', bet);
  f.deleteBet();
  await f.notifications.flush(f.pool);
  await f.make().flush(f.pool);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].chatId, '-5550868176');
  assert.match(f.sent[0].text, /was deleted from the bet log\./);
  assert.deepEqual(Object.values(f.jobs).map(job => job.status), ['cancelled', 'cancelled', 'sent']);
});

test('cancelled receipts cannot be reclaimed from an earlier worker snapshot', async () => {
  const f = fixture();
  await f.notifications.enqueue(f.db, 'source', 'bet-1', 1, 'logged', bet);
  const execute = f.db.execute.bind(f.db);
  f.db.execute = async (sql, params) => sql.includes("status = 'sending'") ? [{ affectedRows: 0 }] : execute(sql, params);
  await f.notifications.flush(f.pool);
  assert.equal(f.sent.length, 0);
});

test('retries stop after three confirmed failures and do not permanently block a later grade receipt', async () => {
  const f = fixture();
  await f.notifications.enqueue(f.db, 'source', 'bet-1', 1, 'logged', bet);
  f.fail(Object.assign(new Error('Rejected'), { telegramSafe: true }));
  for (let i = 0; i < 4; i++) { await f.notifications.flush(f.pool); f.advance(); }
  assert.equal(f.sent.length, 3);
  assert.equal(Object.values(f.jobs)[0].attempts, 3);
  await f.notifications.enqueue(f.db, 'source', 'bet-1', 2, 'grade', bet);
  f.fail(null); await f.notifications.flush(f.pool);
  assert.equal(f.sent.length, 4);
  assert.match(f.sent[3].text, /was graded WIN/);
});
