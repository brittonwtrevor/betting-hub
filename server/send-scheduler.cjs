function createSendScheduler({ sendsService, telegramService, intervalMs = 5000, logger = console }) {
  let timer, pending, stopped = true;
  function tick() {
    if (stopped || pending) return;
    pending = sendsService.processDue(telegramService).catch(() => {
      logger.error('Scheduled sends could not be checked. Will retry on the next tick.');
    }).finally(() => { pending = null; });
  }
  return {
    start() { if (!stopped) return; stopped = false; tick(); timer = setInterval(tick, intervalMs); timer.unref?.(); },
    async close() { stopped = true; clearInterval(timer); if (pending) await pending; },
  };
}
module.exports = { createSendScheduler };
