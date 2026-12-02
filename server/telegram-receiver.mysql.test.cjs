const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, rmSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const mysql = require('mysql2');
const { createTelegramReceiver } = require('./telegram-receiver.cjs');

// Runs an isolated MySQL instance in bootstrap mode, without opening a port or
// touching app data. Opt in with TEST_MYSQLD_BIN=/path/to/mysqld.
test('MySQL imports real replies across collations while excluding exact bot receipts', {
  skip: !process.env.TEST_MYSQLD_BIN,
}, async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'hub-receiver-mysql-'));
  const executable = process.env.TEST_MYSQLD_BIN;
  const messages = path.resolve(path.dirname(executable), '../share/mysql');
  const args = ['--no-defaults', `--datadir=${directory}`,
    ...(existsSync(messages) ? [`--lc-messages-dir=${messages}`] : [])];
  const run = (extra, input = '') => {
    const log = path.join(directory, 'run.log');
    const result = spawnSync(executable, [...args, `--log-error=${log}`, ...extra], {
      input, encoding: 'utf8', timeout: 30000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, existsSync(log) ? readFileSync(log, 'utf8') : result.stderr);
  };
  try {
    run(['--initialize-insecure']);
    const schema = [];
    let query;
    const receiver = createTelegramReceiver({
      env: { LOL_DO_DB_HOST: 'test', LOL_DO_DB_USER: 'test', LOL_DO_DB_PASSWORD: 'test', LOL_DO_DB_NAME: 'test' },
      telegramService: { async getConfig() { return { configured: true, bot: { id: '1' } }; } },
      createPool: () => ({
        async query(sql) { schema.push(sql); return [[]]; },
        async execute(sql, params) {
          if (sql.startsWith('SELECT inbox.')) query = mysql.format(sql, params);
          return [[]];
        },
      }),
    });
    await receiver.readInbox({ forParsing: true, partnerChannels: ['-555'] });
    const sql = ['CREATE DATABASE receiver_test CHARACTER SET utf8mb4;', 'USE receiver_test;',
      ...schema.map(statement => `${statement};`),
      'CREATE TABLE hub_confirm_sources (bot_id BIGINT, chat_id BIGINT, message_id BIGINT, update_id BIGINT);',
      'CREATE TABLE hub_confirm_notifications (bot_id BIGINT, chat_id VARCHAR(200), telegram_message_id BIGINT, payload JSON);',
      'CREATE TABLE assertions (id INT PRIMARY KEY);', 'INSERT INTO assertions VALUES (0);'];
    const texts = ['BAD999 real bet', 'BAD999 numeric receipt', 'BAD999 username receipt',
      'BAD999 reply with DIFFERENT case', 'BAD999 receipt in another chat', 'BAD999 username ID receipt'];
    for (const [index, text] of texts.entries()) {
      const id = (index + 1) * 10;
      sql.push(mysql.format(`INSERT INTO hub_telegram_inbox
        (bot_id, update_id, kind, chat_id, message_id, raw_text, candidate_bet_ids, raw_update, received_at)
        VALUES (1, ?, 'message', -555, ?, ?, ?, ?, '2026-12-02T18:00:00.000Z');`,
      [id, id, text, JSON.stringify(['BAD999']), JSON.stringify({ message: { date: 1796234400,
        chat: { id: -555, username: 'partner_channel' }, text } })]));
    }
    for (const [chat, id, text] of [['-555', 20, 'different text'], ['@PARTNER_CHANNEL', 99, texts[2]],
      ['-555', 99, texts[3].toLowerCase()], ['-777', 50, texts[4]], ['@PARTNER_CHANNEL', 60, 'different text']]) {
      sql.push(mysql.format('INSERT INTO hub_confirm_notifications VALUES (1, ?, ?, ?);', [chat, id, JSON.stringify({ text })]));
    }
    let assertion = 0;
    for (const [tableCollation, connectionCollation] of [['general', 'unicode'], ['unicode', 'general'], ['general', 'general']]) {
      sql.push(`ALTER TABLE hub_confirm_notifications MODIFY chat_id VARCHAR(200) CHARACTER SET utf8mb4 COLLATE utf8mb4_${tableCollation}_ci;`,
        `SET NAMES utf8mb4 COLLATE utf8mb4_${connectionCollation}_ci;`);
      for (const channel of ['-555', '@PARTNER_CHANNEL']) {
        await receiver.readInbox({ forParsing: true, partnerChannels: [channel] });
        sql.push(`CREATE TEMPORARY TABLE selected_replies AS ${query};`,
          `INSERT INTO assertions SELECT IF(COUNT(*) = 3 AND SUM(message_id IN (10, 40, 50)) = 3, ${++assertion}, 0) FROM selected_replies;`,
          'DROP TEMPORARY TABLE selected_replies;');
      }
    }
    run(['--bootstrap'], sql.map(statement => statement.replace(/\n\s*/g, ' ')).join('\n'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
