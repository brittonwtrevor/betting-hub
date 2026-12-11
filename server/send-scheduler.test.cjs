const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSendScheduler } = require('./send-scheduler.cjs');

test('scheduler checks immediately, avoids overlapping ticks, and drains an active send on shutdown', async () => {
  let calls = 0, finish;
  const telegramService = {};
  const scheduler = createSendScheduler({ intervalMs: 5, telegramService, sendsService: {
    async processDue(telegram) { assert.equal(telegram, telegramService); calls++; await new Promise(resolve => { finish = resolve; }); },
  } });
  scheduler.start(); scheduler.start();
  assert.equal(calls, 1);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls, 1);
  let closed = false;
  const closing = scheduler.close().then(() => { closed = true; });
  await Promise.resolve(); assert.equal(closed, false);
  finish(); await closing;
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(calls, 1); assert.equal(closed, true);
});
