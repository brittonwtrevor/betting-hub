const { createHash } = require('node:crypto');
const { confirmationTeam, totalGoalsTeam } = require('../src/features/bets/confirmationFields');
const decode = value => typeof value === 'string' ? JSON.parse(value) : value;
const dollars = value => value == null ? 'Not provided' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);
function notificationText(kind, bet) {
  const odds = bet.odds == null ? 'Not provided' : bet.odds > 0 ? `+${bet.odds}` : bet.odds;
  const text = (value, fallback) => String(value || fallback).replace(/\s+/g, ' ').trim();
  const team = confirmationTeam(bet.team, bet.bet, bet.sport);
  const market = text(bet.bet, 'market needing review');
  const selection = team === totalGoalsTeam && /^(?:total goals|goals? totals?)\b/i.test(market)
    ? market : `${text(team, 'Team needing review')} ${market}`;
  const description = `${selection}, risking ${dollars(bet.risk)} at ${odds}`;
  if (kind === 'delete') return `${description}, was deleted from the bet log. 🗑`;
  if (kind === 'grade') {
    const gameDate = bet.gameAt && Number.isFinite(Date.parse(bet.gameAt)) ? new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(bet.gameAt)) : 'Not provided';
    const header = `BetID: ${text(bet.betId, 'Not provided')} · Game Date (ET): ${gameDate}\nMatch: ${text(bet.game, 'Not provided')}\n`;
    if (bet.grade === 'UNGRADED') return `${header}${description}, is now ungraded with net P/L pending.`;
    const pl = bet.pl == null ? 'pending' : `${bet.pl > 0 ? '+' : ''}${dollars(bet.pl)}`;
    const emoji = bet.grade === 'WIN' ? ' ✅' : bet.grade === 'LOSS' ? ' ❌' : '';
    return `${header}${description}, was graded ${bet.grade} with net P/L of ${pl}.${emoji}`;
  }
  const conversion = bet.originalCurrency === 'CAD' && bet.conversionRate != null
    ? `\nOriginal risk: ${bet.originalRisk == null ? 'Not provided' : 'CAD$' + Number(bet.originalRisk).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\nConversion: 1 CAD = US$${Number(bet.conversionRate).toFixed(6)}` : '';
  const header = `BetID: ${text(bet.betId, 'Not provided')}\nMatch: ${text(bet.game, 'Not provided')}\nBet: ${selection}\nRisk: ${bet.originalCurrency === 'CAD' && bet.risk != null ? 'US' : ''}${dollars(bet.risk)}${conversion}\nOdds: ${odds}\n\nPartner text:\n`;
  const status = `\n\nBet was logged${bet.complete ? '' : '; some details need review in Confirms'} 🎯`;
  const rawResponse = String(bet.rawResponse || '').trim() || 'Not provided';
  const available = 4096 - header.length - status.length;
  const truncated = '\n… [truncated; full text in Confirms]';
  // Keep the saved response intact while fitting Telegram's message limit.
  const reply = rawResponse.length <= available ? rawResponse
    : rawResponse.slice(0, available - truncated.length).replace(/[\uD800-\uDBFF]$/, '') + truncated;
  return `${header}${reply}${status}`;
}

function failureText(message, reason, betIds) {
  const ids = betIds || message.candidateBetIds || message.betIds || [];
  const header = `⚠️ Bet ID: ${ids.join(', ') || 'Not provided'}\n`;
  if (reason === 'currency') return `${header}This message includes CAD$, but no CAD→USD rate was saved when it arrived. No bet was logged. The USD risk needs manual entry in Confirms. Set a rate in Currency Conversion for future submissions.`;
  if (reason === 'unmatched') return `${header}I couldn't match this Bet ID to a bet sent to this Telegram chat. These bets were not logged. Please check the Bet ID and resend your bet details, including selection, risk amount, and odds.`;
  return `${header}I couldn't parse your bet submission. No bet was logged from this submission. Please edit your message to include the selection, risk amount, and odds, or have the bet entered manually in Confirms.`;
}

function createConfirmNotifications({ telegramService, now = () => new Date(), logger = console } = {}) {
  return {
    async ensure(pool) {
      await pool.query(`CREATE TABLE IF NOT EXISTS hub_confirm_notifications (
        id CHAR(64) NOT NULL PRIMARY KEY, bet_row_id VARCHAR(36) NULL, bet_revision INT NOT NULL,
        source_id CHAR(64) NOT NULL, bot_id BIGINT NOT NULL, chat_id VARCHAR(200) NOT NULL, kind VARCHAR(16) NOT NULL,
        payload JSON NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'pending', attempts INT NOT NULL DEFAULT 0,
        retry_at_ms BIGINT NOT NULL DEFAULT 0, telegram_message_id BIGINT NULL, last_error TEXT NULL,
        created_at VARCHAR(24) NOT NULL, updated_at VARCHAR(24) NOT NULL,
        INDEX pending_notifications (status, retry_at_ms), INDEX bet_notifications (source_id, bet_row_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      const [columns] = await pool.query("SHOW COLUMNS FROM hub_confirm_notifications LIKE 'chat_id'");
      if (columns.some(column => /^bigint/i.test(column.Type))) await pool.query('ALTER TABLE hub_confirm_notifications MODIFY chat_id VARCHAR(200) NOT NULL');
      const [betColumns] = await pool.query("SHOW COLUMNS FROM hub_confirm_notifications LIKE 'bet_row_id'");
      if (betColumns.some(column => column.Null === 'NO')) await pool.query('ALTER TABLE hub_confirm_notifications MODIFY bet_row_id VARCHAR(36) NULL');
    },
    async enqueue(db, sourceId, betId, revision, kind, bet) {
      const id = createHash('sha256').update(`${betId}:${revision}:${kind}`).digest('hex');
      const at = now().toISOString();
      await db.execute(`INSERT INTO hub_confirm_notifications
        (id, bet_row_id, bet_revision, source_id, bot_id, chat_id, kind, payload, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id`,
      [id, betId, revision, sourceId, bet.notificationBotId || bet.telegramBotId, bet.notificationChatId || bet.telegramChatId, kind, JSON.stringify({ text: notificationText(kind, bet) }), at, at]);
      return { id, kind, status: 'pending', error: null, updatedAt: at };
    },
    async enqueueFailure(db, sourceId, revision, source, reason, betIds) {
      const message = source.message;
      const botId = source.notificationBotId || message.botId;
      const chatId = source.notificationChatId || message.chatId;
      if (!botId || !chatId) return;
      // One warning per submitted message version, including manual AI retries.
      const id = createHash('sha256').update(JSON.stringify(['failure', sourceId, message.updateId ?? null])).digest('hex');
      const at = now().toISOString();
      await db.execute(`INSERT INTO hub_confirm_notifications
        (id, bet_row_id, bet_revision, source_id, bot_id, chat_id, kind, payload, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id`,
      [id, null, revision, sourceId, botId, chatId, 'failure', JSON.stringify({ text: failureText(message, reason, betIds), updateId: message.updateId ?? null }), at, at]);
    },
    async flush(pool) {
      if (!telegramService) return;
      let db, locked = false, reusable = true;
      try {
        db = await pool.getConnection();
        const [[lock]] = await db.execute("SELECT GET_LOCK('betting-hub:confirm-notifications', 0) AS acquired");
        if (Number(lock.acquired) !== 1) return;
        locked = true;
        // A crashed request may already have reached Telegram. Never resend it
        // automatically: sendMessage has no delivery idempotency key.
        await db.execute("UPDATE hub_confirm_notifications SET status = 'uncertain', last_error = ?, updated_at = ? WHERE status = 'sending'",
          ['Delivery was interrupted. Check the partner chat before sending another message.', now().toISOString()]);
        const [jobs] = await db.execute(`SELECT n.*, b.payload AS bet_payload, s.update_id AS source_update_id,
          s.status AS source_status FROM hub_confirm_notifications n
          LEFT JOIN hub_confirm_bets b ON b.id = n.bet_row_id
          JOIN hub_confirm_sources s ON s.id = n.source_id
          WHERE n.status = 'pending' OR (n.status = 'error' AND n.attempts < 3 AND n.retry_at_ms <= ?)
          ORDER BY n.created_at, n.bet_revision, n.id LIMIT 10`, [now().getTime()]);
        for (const job of jobs) {
          const obsoleteFailure = job.kind === 'failure' &&
            (Number(decode(job.payload).updateId) !== Number(job.source_update_id) || ['parsed', 'manual'].includes(job.source_status));
          if (obsoleteFailure || (job.kind !== 'failure' && (!job.bet_payload || (decode(job.bet_payload).deletedAt && job.kind !== 'delete')))) {
            await db.execute("UPDATE hub_confirm_notifications SET status = 'cancelled', updated_at = ? WHERE id = ?", [now().toISOString(), job.id]);
            continue;
          }
          // Pause later messages for this bet while an earlier receipt awaits a
          // definitive delivery. This keeps LOGGED before GRADED after failures.
          const [[earlier]] = ['delete', 'failure'].includes(job.kind) ? [[{ n: 0 }]] : await db.execute(`SELECT COUNT(*) AS n FROM hub_confirm_notifications
            WHERE bet_row_id = ? AND bet_revision < ? AND (status IN ('pending', 'sending') OR (status = 'error' AND attempts < 3))`, [job.bet_row_id, job.bet_revision]);
          if (Number(earlier.n)) continue;
          const [claimed] = await db.execute("UPDATE hub_confirm_notifications SET status = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status IN ('pending', 'error')", [now().toISOString(), job.id]);
          if (!claimed.affectedRows) continue;
          try {
            const result = await telegramService.sendMessage({ chatId: String(job.chat_id), expectedBotId: String(job.bot_id), text: decode(job.payload).text });
            await db.execute("UPDATE hub_confirm_notifications SET status = 'sent', telegram_message_id = ?, last_error = NULL, updated_at = ? WHERE id = ?",
              [result.message.messageId, now().toISOString(), job.id]);
          } catch (error) {
            const uncertain = error.deliveryUncertain || !error.telegramSafe;
            await db.execute('UPDATE hub_confirm_notifications SET status = ?, last_error = ?, retry_at_ms = ?, updated_at = ? WHERE id = ?',
              [uncertain ? 'uncertain' : 'error', uncertain ? 'Delivery unconfirmed. Check the partner chat before sending another message.' : error.message,
                now().getTime() + 60000, now().toISOString(), job.id]);
          }
        }
      } catch { logger.error('Telegram confirmation delivery is unavailable. Saved bets and queued receipts are preserved.'); }
      finally {
        if (db) {
          if (locked) {
            try { await db.execute("SELECT RELEASE_LOCK('betting-hub:confirm-notifications')"); }
            catch { reusable = false; db.destroy(); }
          }
          if (reusable) db.release();
        }
      }
    },
  };
}
module.exports = { createConfirmNotifications, notificationText, failureText };
