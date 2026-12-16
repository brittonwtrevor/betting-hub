const http = require('node:http');
const fs = require('node:fs');
const { readFile, realpath, stat } = require('node:fs/promises');
const path = require('node:path');
const { createHash, timingSafeEqual } = require('node:crypto');

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

const digest = value => createHash('sha256').update(value).digest();

function createHandler({ username, password, directory, requireHttps = true, upcomingGamesService, hockeyGamesService, sendsService, sendGroupsService, telegramService, telegramReceiver, confirmsService, partnersService, partnerMessagesService, feedHealthService, projectTasksService, lukeOriginatorService, currencyService }) {
  if (!username || !password || username.includes(':') || /[\r\n]/.test(username)) {
    throw new Error('Set APP_AUTH_USERNAME and APP_AUTH_PASSWORD before starting Betting Hub.');
  }
  const root = fs.realpathSync(directory);
  const expected = digest(`${username}:${password}`);
  const webhookLimits = new Map();

  function reply(response, status, body, extraHeaders = {}, head = false) {
    response.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Length': Buffer.byteLength(body),
      ...extraHeaders,
    });
    response.end(head ? undefined : body);
  }

  async function handle(request, response) {
    const head = request.method === 'HEAD';
    const rawPath = (request.url || '/').split('?')[0];

    // A content-free endpoint for platform probes; the app itself stays gated.
    if (rawPath === '/healthz' && ['GET', 'HEAD'].includes(request.method)) {
      return reply(response, 200, 'ok\n', {}, head);
    }

    // DigitalOcean terminates TLS and forwards the original scheme.
    const secure = request.socket?.encrypted || request.headers['x-forwarded-proto'] === 'https';
    if (requireHttps && !secure) {
      return reply(response, 426, 'Open Betting Hub over HTTPS.\n', {}, head);
    }

    // Only this endpoint uses partner-scoped credentials. Dashboard routes keep
    // their existing Basic authentication and browser write protection.
    const incomingWebhook = /^\/api\/webhooks\/partners\/([a-zA-Z0-9_-]{1,100})\/confirms$/.exec(rawPath);
    if (incomingWebhook) {
      const json = (status, value, headers = {}) => reply(response, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8', ...headers }, head);
      if (request.method !== 'POST') return json(405, { message: 'Use POST to submit a bet.' }, { Allow: 'POST' });
      if (!partnersService || !confirmsService) return json(503, { message: 'Webhook submissions are unavailable.' });
      const bearer = /^Bearer ([a-f0-9]{64})$/i.exec(request.headers.authorization || '');
      if (!bearer) return json(401, { message: 'A partner webhook bearer token is required.' });
      try {
        const partner = await partnersService.authenticateWebhook(incomingWebhook[1], bearer[1]);
        const time = Date.now();
        let limit = webhookLimits.get(partner.id);
        if (!limit || limit.until <= time) { limit = { until: time + 60000, count: 0 }; webhookLimits.set(partner.id, limit); }
        if (++limit.count > 60) return json(429, { message: 'Limit of 60 webhook requests per minute reached. Retry with the same submissionId.' }, { 'Retry-After': '60' });
        if (webhookLimits.size > 1000) for (const [key, item] of webhookLimits) if (item.until <= time) webhookLimits.delete(key);
        if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) return json(415, { message: 'Webhook submissions require JSON.' });
        let size = 0;
        const chunks = [];
        for await (const chunk of request) {
          size += Buffer.byteLength(chunk);
          if (size > 32768) return json(413, { message: 'This webhook submission is too large.' });
          chunks.push(Buffer.from(chunk));
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return json(400, { message: 'Invalid webhook JSON.' }); }
        const result = await confirmsService.submitWebhook(partner, body);
        return json(result.duplicate ? 200 : 202, result);
      } catch (error) {
        if (error.partnerSafe || error.confirmSafe || error.telegramSafe) return json(error.status || 400, { message: error.message });
        return json(503, { message: 'Unable to accept this submission. Retry with the same submissionId.' });
      }
    }

    const authorization = request.headers.authorization || '';
    const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(authorization);
    const supplied = match ? digest(Buffer.from(match[1], 'base64')) : digest('');
    if (!match || !timingSafeEqual(supplied, expected)) {
      return reply(response, 401, 'Authentication required.\n', {
        'WWW-Authenticate': 'Basic realm="Betting Hub", charset="UTF-8"',
      }, head);
    }

    let pathname;
    try { pathname = decodeURIComponent(rawPath); }
    catch { return reply(response, 400, 'Invalid path.\n', {}, head); }
    if (!pathname.startsWith('/') || /[\\\0]/.test(pathname) || pathname.split('/').some(part => part.startsWith('.'))) {
      return reply(response, 404, 'Not found.\n', {}, head);
    }

    const telegramRoute = /^\/api\/telegram\/(config|test|updates|messages)$/.exec(pathname);
    if (telegramRoute) {
      const action = telegramRoute[1];
      const allowed = action === 'config' ? ['GET', 'HEAD', 'PUT'] : ['POST'];
      if (!allowed.includes(request.method)) return reply(response, 405, 'Method not allowed.\n', { Allow: allowed.join(', ') });
      const json = (status, value) => reply(response, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      try {
        let body;
        if (!['GET', 'HEAD'].includes(request.method)) {
          if (request.headers['x-betting-hub'] !== 'telegram' || request.headers['sec-fetch-site'] === 'cross-site') return json(403, { message: 'Open Telegram in Betting Hub to use this connection.' });
          if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) return json(415, { message: 'Telegram requests require JSON.' });
          let size = 0;
          const chunks = [];
          for await (const chunk of request) {
            size += Buffer.byteLength(chunk);
            if (size > 32768) return json(413, { message: 'This Telegram request is too large.' });
            chunks.push(Buffer.from(chunk));
          }
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
          catch { return json(400, { message: 'Invalid Telegram JSON.' }); }
        }
        if (!telegramService) return json(503, { message: 'Telegram is not configured on this server yet.' });
        if (action === 'config') return json(200, request.method === 'PUT' ? await telegramService.saveConfig(body) : await telegramService.getConfig());
        if (action === 'test') return json(200, await telegramService.testConnection());
        if (action === 'updates') {
          if (!telegramReceiver) return json(503, { message: 'Telegram inbox storage is not configured on this server yet.' });
          return json(200, await telegramReceiver.readInbox());
        }
        return json(200, await telegramService.sendMessage(body));
      } catch (error) {
        if (error.telegramSafe) return json(error.status, { message: error.message });
        return json(error.code === 'DB_NOT_CONFIGURED' ? 503 : 502, { message: error.code === 'DB_NOT_CONFIGURED' ? 'Configure the app database to save Telegram credentials.' : 'Unable to load or save the Telegram connection. Please try again.' });
      }
    }

    const partnerMessageRoute = /^\/api\/partner-messages(?:\/([a-f0-9-]{36})(\/retry)?)?$/.exec(pathname);
    if (partnerMessageRoute) {
      const [, id, retry] = partnerMessageRoute;
      const allowed = retry ? ['POST'] : id ? ['GET', 'HEAD'] : ['GET', 'HEAD', 'POST'];
      if (!allowed.includes(request.method)) return reply(response, 405, 'Method not allowed.\n', { Allow: allowed.join(', ') });
      const json = (status, value) => reply(response, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      try {
        if (!partnerMessagesService) return json(503, { message: 'Partner messaging is unavailable.' });
        if (['GET', 'HEAD'].includes(request.method)) return json(200, id ? { message: await partnerMessagesService.get(id) } : { messages: await partnerMessagesService.list() });
        if (request.headers['x-betting-hub'] !== 'partner-messages' || request.headers['sec-fetch-site'] === 'cross-site') return json(403, { message: 'Open Partner Messages in Betting Hub to send a message.' });
        if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) return json(415, { message: 'Partner messages require JSON.' });
        let size = 0; const chunks = [];
        for await (const chunk of request) {
          size += Buffer.byteLength(chunk);
          if (size > 98304) return json(413, { message: 'This message request is too large.' });
          chunks.push(Buffer.from(chunk));
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return json(400, { message: 'Invalid message JSON.' }); }
        return json(retry ? 200 : 201, { message: retry ? await partnerMessagesService.retry(id) : await partnerMessagesService.add(body) });
      } catch (error) {
        if (error.partnerMessageSafe || error.telegramSafe) return json(error.status || 400, { message: error.message });
        return json(error.code === 'DB_NOT_CONFIGURED' ? 503 : 502, { message: 'Unable to load or queue partner messages. Check delivery status before trying again.' });
      }
    }

    const partnerRoute = /^\/api\/partners(?:\/(ledger\/payments|[a-zA-Z0-9_-]{1,100}))?$/.exec(pathname);
    if (partnerRoute) {
      const id = partnerRoute[1];
      const payments = id === 'ledger/payments';
      const allowed = id === 'import' ? ['POST'] : id && !payments ? ['PATCH'] : ['GET', 'HEAD', 'POST'];
      if (!allowed.includes(request.method)) return reply(response, 405, 'Method not allowed.\n', { Allow: allowed.join(', ') });
      const json = (status, value) => reply(response, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      try {
        let body;
        if (!['GET', 'HEAD'].includes(request.method)) {
          if (request.headers['x-betting-hub'] !== 'partners' || request.headers['sec-fetch-site'] === 'cross-site') return json(403, { message: `Open Partner Accounting in Betting Hub to save ${payments ? 'payments' : 'partners'}.` });
          if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) return json(415, { message: 'Partner requests require JSON.' });
          let size = 0; const chunks = [];
          for await (const chunk of request) {
            size += Buffer.byteLength(chunk);
            if (size > 98304) return json(413, { message: 'This partner request is too large.' });
            chunks.push(Buffer.from(chunk));
          }
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
          catch { return json(400, { message: 'Invalid partner JSON.' }); }
        }
        if (!partnersService) return json(503, { message: 'Partner storage is not configured yet.' });
        if (payments) {
          if (request.method === 'POST') return json(201, { payment: await partnersService.addPayment(body) });
          return json(200, { payments: await partnersService.listPayments() });
        }
        if (id === 'import') return json(200, await partnersService.importLegacy(body));
        if (request.method === 'PATCH') return json(200, { partner: await partnersService.update(id, body) });
        if (request.method === 'POST') return json(200, { partner: await partnersService.add(body) });
        return json(200, { partners: await partnersService.list() });
      } catch (error) {
        if (error.partnerSafe) return json(error.status || 400, { message: error.message });
        return json(error.code === 'DB_NOT_CONFIGURED' ? 503 : 502, { message: `Unable to load or save ${payments ? 'partner payments' : 'partners'}. Please try again.` });
      }
    }
    const projectTaskRoute = /^\/api\/project-tasks(?:\/([^/]+))?$/.exec(pathname);
    if (projectTaskRoute) {
      const id = projectTaskRoute[1];
      const allowed = id ? ['PATCH'] : ['GET', 'HEAD', 'POST'];
      if (!allowed.includes(request.method)) return reply(response, 405, 'Method not allowed.\n', { Allow: allowed.join(', ') });
      const json = (status, value) => reply(response, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      const reading = ['GET', 'HEAD'].includes(request.method);
      try {
        if (!projectTasksService) return json(503, { message: 'Project task storage is unavailable.' });
        if (reading) return json(200, { tasks: await projectTasksService.list() });

        if (request.headers['x-betting-hub'] !== 'project-tasks' || request.headers['sec-fetch-site'] === 'cross-site') return json(403, { message: 'Open Project Management in Betting Hub to save tasks.' });
        if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) return json(415, { message: 'Project tasks require JSON.' });
        let size = 0;
        const chunks = [];
        for await (const chunk of request) {
          size += Buffer.byteLength(chunk);
          if (size > 32 * 1024) return json(413, { message: 'This task request is too large.' });
          chunks.push(Buffer.from(chunk));
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return json(400, { message: 'Invalid task JSON.' }); }
        if (id) return json(200, { task: await projectTasksService.updateStatus(id, body) });
        return json(201, { task: await projectTasksService.add(body) });
      } catch (error) {
        if (error.taskSafe) return json(error.status, { message: error.message });
        const message = reading ? 'Unable to load tasks. Try refreshing.' : 'Unable to save the task. Try again.';
        return json(error.code === 'DB_NOT_CONFIGURED' ? 503 : 502, { message });
      }
    }
    if (pathname === '/api/currency-conversion') {
      const json = (status, value) => reply(response, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      if (!['GET', 'HEAD', 'PATCH'].includes(request.method)) return json(405, { message: 'Use GET or PATCH for currency settings.' });
      try {
        if (!currencyService) return json(503, { message: 'Currency settings are unavailable.' });
        if (request.method !== 'PATCH') return json(200, { settings: await currencyService.settings() });
        if (request.headers['x-betting-hub'] !== 'currency-conversion' || request.headers['sec-fetch-site'] === 'cross-site') return json(403, { message: 'Open Currency Conversion in Betting Hub to save the rate.' });
        if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) return json(415, { message: 'Currency settings require JSON.' });
        let size = 0;
        const chunks = [];
        for await (const chunk of request) {
          size += Buffer.byteLength(chunk);
          if (size > 4096) return json(413, { message: 'This currency settings request is too large.' });
          chunks.push(Buffer.from(chunk));
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return json(400, { message: 'Invalid currency settings JSON.' }); }
        return json(200, { settings: await currencyService.save(body) });
      } catch (error) {
        if (error.currencySafe) return json(error.status || 400, { message: error.message });
        return json(error.code === 'DB_NOT_CONFIGURED' ? 503 : 502, { message: 'Unable to load or save the conversion rate. Try refreshing.' });
      }
    }
    const lukeRoute = /^\/api\/luke-originator(?:\/(settlements|caps)\/([A-Z]{3}\d{3}))?$/.exec(pathname);
    if (lukeRoute) {
      const action = lukeRoute[1];
      const betId = lukeRoute[2];
      const allowed = betId ? ['PATCH'] : ['GET', 'HEAD', 'PATCH'];
      if (!allowed.includes(request.method)) return reply(response, 405, 'Method not allowed.\n', { Allow: allowed.join(', ') });
      const json = (status, value) => reply(response, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      try {
        if (!lukeOriginatorService) return json(503, { message: 'Luke Originator storage is unavailable.' });
        if (request.method !== 'PATCH') return json(200, await lukeOriginatorService.report());
        if (request.headers['x-betting-hub'] !== 'luke-originator' || request.headers['sec-fetch-site'] === 'cross-site') return json(403, { message: 'Open Luke Originator in Betting Hub to save changes.' });
        if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) return json(415, { message: 'Allocation requests require JSON.' });
        let size = 0;
        const chunks = [];
        for await (const chunk of request) {
          size += Buffer.byteLength(chunk);
          if (size > 4096) return json(413, { message: 'This allocation request is too large.' });
          chunks.push(Buffer.from(chunk));
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return json(400, { message: 'Invalid allocation JSON.' }); }
        if (action === 'caps') return json(200, { row: await lukeOriginatorService.setCap(betId, body) });
        if (action === 'settlements') return json(200, { settlement: await lukeOriginatorService.setSettlement(betId, body) });
        return json(200, { settings: await lukeOriginatorService.save(body) });
      } catch (error) {
        if (error.lukeSafe) return json(error.status || 400, { message: error.message });
        return json(error.code === 'DB_NOT_CONFIGURED' ? 503 : 502, { message: 'Unable to load or save Luke Originator. Try refreshing.' });
      }
    }
    if (pathname === '/api/confirms/bets') {
      if (!['GET', 'HEAD'].includes(request.method)) return reply(response, 405, 'Method not allowed.\n', { Allow: 'GET, HEAD' });
      const json = (status, value) => reply(response, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      if (!confirmsService) return json(503, { message: 'Bet report storage is not configured yet.' });
      const includeIncomplete = new URLSearchParams((request.url || '').split('?')[1]).get('includeIncomplete') === 'true';
      try { return json(200, { bets: await confirmsService.listReportBets({ includeIncomplete }) }); }
      catch (error) { return json(error.code === 'DB_NOT_CONFIGURED' ? 503 : 502, { message: 'Unable to load confirmed bet data. Try refreshing.' }); }
    }
    const confirmRoute = /^\/api\/confirms(?:\/sources\/([a-f0-9]{64})\/(manual|retry)|\/bets\/([a-zA-Z0-9-]{1,36}))?$/.exec(pathname);
    if (confirmRoute) {
      const [, sourceId, action, betId] = confirmRoute;
      const allowed = sourceId ? ['POST'] : betId ? ['PATCH', 'DELETE'] : ['GET', 'HEAD'];
      if (!allowed.includes(request.method)) return reply(response, 405, 'Method not allowed.\n', { Allow: allowed.join(', ') });
      const json = (status, value) => reply(response, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      try {
        let body;
        if (!['GET', 'HEAD'].includes(request.method)) {
          if (request.headers['x-betting-hub'] !== 'confirms' || request.headers['sec-fetch-site'] === 'cross-site') return json(403, { message: 'Open Confirms in Betting Hub to edit or grade bets.' });
          if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) return json(415, { message: 'Confirms requests require JSON.' });
          let size = 0;
          const chunks = [];
          for await (const chunk of request) {
            size += Buffer.byteLength(chunk);
            if (size > 32768) return json(413, { message: 'This confirmation request is too large.' });
            chunks.push(Buffer.from(chunk));
          }
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
          catch { return json(400, { message: 'Invalid confirmation JSON.' }); }
        }
        if (!confirmsService) return json(503, { message: 'Confirms storage is not configured yet.' });
        if (betId) return json(200, { bet: await (request.method === 'DELETE' ? confirmsService.remove(betId, body, username) : confirmsService.update(betId, body, username)) });
        if (action === 'manual') return json(200, { bet: await confirmsService.addManual(sourceId, body, username) });
        if (action === 'retry') return json(200, await confirmsService.retry(sourceId, body));
        return json(200, await confirmsService.list());
      } catch (error) {
        if (error.confirmSafe) return json(error.status || 400, { message: error.message });
        return json(error.code === 'DB_NOT_CONFIGURED' ? 503 : 502, { message: 'Unable to load or save Confirms. Please try again.' });
      }
    }
    const groupRoute = /^\/api\/send-groups(?:\/([a-zA-Z0-9-]{1,36}))?$/.exec(pathname);
    const batchSchedule = pathname === '/api/send-drafts/schedule-batch';
    const draftRoute = groupRoute || (batchSchedule ? [pathname, undefined, '/schedule-batch'] : /^\/api\/send-drafts(?:\/([a-zA-Z0-9-]{1,36})(\/(?:send|schedule|cancel-schedule))?)?$/.exec(pathname));
    if (draftRoute) {
      const id = draftRoute[1];
      const action = draftRoute[2];
      const sending = action === '/send';
      const allowed = action ? ['POST'] : id ? ['PATCH', 'DELETE'] : ['GET', 'HEAD', 'POST'];
      if (!allowed.includes(request.method)) return reply(response, 405, 'Method not allowed.\n', { Allow: allowed.join(', ') });
      const json = (status, value) => reply(response, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      try {
        let body;
        if (!['GET', 'HEAD'].includes(request.method)) {
          // A custom header plus JSON prevents authenticated cross-site form writes.
          if (request.headers['x-betting-hub'] !== 'sends' || request.headers['sec-fetch-site'] === 'cross-site') return json(403, { message: 'Open Sends in Betting Hub to edit drafts.' });
          if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) return json(415, { message: 'Drafts require JSON.' });
          let size = 0;
          const chunks = [];
          for await (const chunk of request) {
            size += Buffer.byteLength(chunk);
            if (size > (batchSchedule ? 2097152 : 98304)) throw Object.assign(new Error(batchSchedule ? 'This batch is too large. Select fewer bets.' : 'This draft is too large.'), { status: 413 });
            chunks.push(Buffer.from(chunk));
          }
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
          catch { throw Object.assign(new Error('Invalid draft JSON.'), { status: 400 }); }
        }
        if (groupRoute) {
          if (!sendGroupsService) throw Object.assign(new Error(), { code: 'DB_NOT_CONFIGURED' });
          if (request.method === 'GET' || head) return json(200, { groups: await sendGroupsService.list() });
          if (request.method !== 'DELETE') return json(200, { group: await sendGroupsService.save(id, body) });
          await sendGroupsService.remove(id, body);
          return json(200, { removed: true });
        }
        if (!sendsService) throw Object.assign(new Error(), { code: 'DB_NOT_CONFIGURED' });
        if (batchSchedule) return json(200, { drafts: await sendsService.scheduleBatch(body, telegramService) });
        if (sending) return json(200, { draft: await sendsService.send(id, body, telegramService) });
        if (action === '/schedule') return json(200, { draft: await sendsService.schedule(id, body, telegramService) });
        if (action === '/cancel-schedule') return json(200, { draft: await sendsService.cancelSchedule(id, body) });
        if (request.method === 'GET' || head) return json(200, { drafts: await sendsService.list() });
        if (request.method === 'POST') return json(200, { draft: await sendsService.add(body) });
        if (request.method === 'PATCH') return json(200, { draft: await sendsService.update(id, body) });
        await sendsService.remove(id, body?.revision);
        return json(200, { removed: true });
      } catch (error) {
        if ([400, 404, 409, 413].includes(error.status)) return json(error.status, { message: error.message });
        const missing = error.code === 'DB_NOT_CONFIGURED';
        return json(missing ? 503 : 502, { message: missing ? 'Sends storage is not configured yet.' : sending ? 'Unable to confirm delivery. Refresh Sends and check the partner chats before retrying.' : 'Unable to save or load Sends. Please try again.' });
      }
    }
    if (!['GET', 'HEAD'].includes(request.method)) {
      return reply(response, 405, 'Method not allowed.\n', { Allow: 'GET, HEAD' });
    }

    if (pathname === '/api/monitoring/feeds') {
      const json = (status, value) => reply(response, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      if (!feedHealthService) return json(503, { message: 'Feed monitoring is unavailable.' });
      try { return json(200, { feeds: await feedHealthService.list() }); }
      catch { return json(503, { message: 'Unable to read feed telemetry.' }); }
    }
    if (pathname === '/api/hockey/live-odds') {
      const json = (status, value) => reply(response, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, head);
      try { return json(200, await hockeyGamesService.getLiveOdds()); }
      catch { return json(503, { message: 'Fresh sportsbook odds are unavailable.' }); }
    }
    if (pathname === '/api/hockey/future-games') {
      try {
        if (!hockeyGamesService) throw Object.assign(new Error(), { code: 'DB_NOT_CONFIGURED' });
        return reply(response, 200, JSON.stringify(await hockeyGamesService.getFutureGames()), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      } catch (error) {
        const unpublished = ['ER_NO_SUCH_TABLE', 'HOCKEY_NOT_PUBLISHED'].includes(error.code);
        const unconfigured = error.code === 'DB_NOT_CONFIGURED';
        return reply(response, unpublished || unconfigured ? 503 : 502, JSON.stringify({
          code: unpublished ? 'HOCKEY_NOT_PUBLISHED' : unconfigured ? 'DB_NOT_CONFIGURED' : 'DB_UNAVAILABLE',
          message: unpublished ? 'Hockey Future Games have not been published yet. Run the hockey publisher after exporting Shiny data.'
            : unconfigured ? 'Hockey data connection is not configured yet.' : 'Unable to load hockey data. Try refreshing shortly.',
        }), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      }
    }
    if (pathname === '/api/lol/upcoming-games') {
      try {
        if (!upcomingGamesService) throw Object.assign(new Error(), { code: 'DB_NOT_CONFIGURED' });
        const data = await upcomingGamesService.getUpcomingGames();
        return reply(response, 200, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      } catch (error) {
        const unconfigured = error.code === 'DB_NOT_CONFIGURED';
        return reply(response, unconfigured ? 503 : 502, JSON.stringify({
          code: unconfigured ? 'DB_NOT_CONFIGURED' : 'DB_UNAVAILABLE',
          message: unconfigured ? 'League of Legends data connection is not configured yet.' : 'Unable to load League of Legends data. Try refreshing shortly.',
        }), { 'Content-Type': 'application/json; charset=utf-8' }, head);
      }
    }
    if (pathname.startsWith('/api/')) return reply(response, 404, 'Not found.\n', {}, head);

    let file = path.resolve(root, `.${pathname}`);
    if (file !== root && !file.startsWith(`${root}${path.sep}`)) {
      return reply(response, 404, 'Not found.\n', {}, head);
    }
    try {
      const info = await stat(file).catch(error => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
        throw error;
      });
      if (!info?.isFile()) {
        if (path.extname(pathname)) return reply(response, 404, 'Not found.\n', {}, head);
        file = path.join(root, 'index.html');
      }
      file = await realpath(file);
      if (!file.startsWith(`${root}${path.sep}`)) {
        return reply(response, 404, 'Not found.\n', {}, head);
      }
      const body = await readFile(file);
      return reply(response, 200, body, {
        'Content-Type': contentTypes[path.extname(file)] || 'application/octet-stream',
      }, head);
    } catch (error) {
      return reply(response, error.code === 'ENOENT' ? 404 : 500, 'Unable to serve this page.\n', {}, head);
    }
  }

  return (request, response) => handle(request, response).catch(() => {
    if (!response.headersSent) reply(response, 500, 'Unable to serve this page.\n');
    else response.end();
  });
}

if (require.main === module) {
  try {
    const development = process.argv.includes('--dev');
    const upcomingGamesService = require('./lol.cjs').createUpcomingGamesService();
    const feedHealthService = require('./feed-health.cjs').createFeedHealthService();
    const hockeyGamesService = require('./hockey.cjs').createHockeyGamesService();
    const partnersService = require('./partners.cjs').createPartnersService();
    const sendGroupsService = require('./send-groups.cjs').createSendGroupsService({ partnersService });
    const sendsService = require('./sends.cjs').createSendsService({ partnersService, sendGroupsService });
    const projectTasksService = require('./project-tasks.cjs').createProjectTasksService();
    const telegramService = require('./telegram.cjs').createTelegramService();
    const sendScheduler = require('./send-scheduler.cjs').createSendScheduler({ sendsService, telegramService });
    const currencyService = require('./currency.cjs').createCurrencyService();
    const partnerMessagesService = require('./partner-messages.cjs').createPartnerMessagesService({ partnersService, telegramService });
    const telegramReceiver = require('./telegram-receiver.cjs').createTelegramReceiver({ telegramService, sendsService, currencyService });
    const confirmsService = require('./confirms.cjs').createConfirmsService({ telegramReceiver, sendsService, telegramService, partnersService, currencyService });
    const lukeOriginatorService = require('./luke-originator.cjs').createLukeOriginatorService({ confirmsService });
    const handler = createHandler({
      username: process.env.APP_AUTH_USERNAME,
      password: process.env.APP_AUTH_PASSWORD,
      directory: path.join(__dirname, '..', development ? 'public' : '_static'),
      requireHttps: !development && process.env.APP_ALLOW_HTTP !== 'true',
      upcomingGamesService, hockeyGamesService, sendsService, sendGroupsService, telegramService, telegramReceiver, confirmsService, partnersService, partnerMessagesService, feedHealthService, projectTasksService, lukeOriginatorService, currencyService,
    });
    const port = Number(process.env.PORT || 8080);
    const server = http.createServer(handler).listen(port, development ? '127.0.0.1' : '0.0.0.0', () => {
      console.log(`Betting Hub listening on port ${port}; authentication required.`);
      telegramReceiver.start();
      confirmsService.start();
      partnerMessagesService.start();
      sendScheduler.start();
    });
    async function shutdown() {
      server.close();
      await sendScheduler.close();
      await sendGroupsService.close();
      await partnerMessagesService.close();
      await confirmsService.close();
      await telegramReceiver.close();
      await Promise.allSettled([telegramService.close(), sendsService.close(), upcomingGamesService.close(), hockeyGamesService.close(), partnersService.close(), feedHealthService.close(), projectTasksService.close(), lukeOriginatorService.close(), currencyService.close()]);
    }
    process.once('SIGTERM', () => { void shutdown(); });
    process.once('SIGINT', () => { void shutdown(); });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { createHandler };
