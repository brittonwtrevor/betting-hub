const https = require('node:https');
const dns = require('node:dns/promises');
const { BlockList, isIP } = require('node:net');
const { validateWebhookSecret } = require('./webhook-secret.cjs');
const { errorCode, sanitizeWebhookDiagnostic } = require('./webhook-diagnostics.cjs');

const fail = (message, status = 400) => Object.assign(new Error(message), { status, webhookSafe: true });
const blocked = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(address, prefix, 'ipv4');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
blocked.addSubnet('2001::', 23, 'ipv6');
blocked.addSubnet('2001:db8::', 32, 'ipv6');
blocked.addSubnet('2002::', 16, 'ipv6');
function publicAddress(address) {
  const family = isIP(address);
  return family === 4 ? !blocked.check(address, 'ipv4') : family === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}
function webhookUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw fail('Enter a valid HTTPS webhook URL.'); }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (typeof value !== 'string' || value.length > 2048 || url.protocol !== 'https:' || url.username || url.password || url.hash ||
      hostname === 'localhost' || /\.(?:localhost|local|internal)$/.test(hostname) ||
      (isIP(hostname) ? !publicAddress(hostname) : !hostname.includes('.'))) {
    throw fail('Use a public HTTPS webhook URL without a username, password, or fragment.');
  }
  return url.toString();
}

function createWebhookDelivery({ lookup = dns.lookup, request = https.request, clock = Date.now,
  dnsTimeoutMs = 3000, requestTimeoutMs = 10000 } = {}) {
  return {
    async send({ url, deliveryId, payload, secret }) {
      const started = clock();
      let target, hostname, addresses, lookupTimer, dnsElapsedMs, selectedAddress;
      const diagnostic = (stage, code, extra = {}) => sanitizeWebhookDiagnostic({ stage, code, hostname,
        port: target ? Number(target.port || 443) : undefined, addresses, selectedAddress,
        elapsedMs: Math.max(0, clock() - started), dnsElapsedMs, secretConfigured: !!secret, ...extra });
      const failure = (message, stage, code, extra = {}, status = 502) => Object.assign(fail(message, status), { diagnostic: diagnostic(stage, code, extra) });
      try { target = new URL(webhookUrl(url)); hostname = target.hostname.replace(/^\[|\]$/g, ''); }
      catch { throw failure('Enter a valid public HTTPS webhook URL.', 'validation', 'INVALID_URL', {}, 400); }
      try { if (secret !== undefined && secret !== '') validateWebhookSecret(secret); }
      catch { throw failure('The outgoing webhook secret contains an invalid header value.', 'configuration', 'INVALID_SECRET', {}, 400); }
      const dnsStarted = clock();
      try { addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await Promise.race([
        lookup(hostname, { all: true, verbatim: true }),
        new Promise((_, reject) => { lookupTimer = setTimeout(() => reject(Object.assign(new Error('DNS timeout'), { code: 'DNS_TIMEOUT' })), dnsTimeoutMs); }),
      ]); }
      catch (error) {
        dnsElapsedMs = Math.max(0, clock() - dnsStarted);
        const code = errorCode(error, 'DNS_LOOKUP_ERROR');
        throw failure(code === 'DNS_TIMEOUT' ? `Webhook DNS lookup timed out after ${dnsTimeoutMs} ms for ${hostname} (DNS_TIMEOUT).`
          : `Webhook DNS lookup failed for ${hostname} (${code}).`, 'dns', code,
        { syscall: error?.syscall, errno: error?.errno, ...(code === 'DNS_TIMEOUT' ? { timeoutMs: dnsTimeoutMs } : {}) });
      }
      finally { clearTimeout(lookupTimer); }
      dnsElapsedMs = Math.max(0, clock() - dnsStarted);
      if (!addresses.length) throw failure('Webhook hostname returned no addresses.', 'dns', 'NO_DNS_ADDRESSES');
      if (addresses.some(item => !publicAddress(item.address))) throw failure('Webhook must resolve only to public internet addresses.', 'validation', 'BLOCKED_ADDRESS', {}, 400);
      // Pin the validated address for this connection, including after DNS changes.
      const address = addresses[0];
      selectedAddress = address.address;
      const body = JSON.stringify(payload);
      return new Promise((resolve, reject) => {
        let settled = false, stage = 'connect', req;
        const timer = setTimeout(() => {
          finish(failure(`Webhook request timed out after ${requestTimeoutMs} ms (${stage}; REQUEST_TIMEOUT). Retry uses the same delivery ID.`, stage, 'REQUEST_TIMEOUT', { timeoutMs: requestTimeoutMs }));
          req?.destroy();
        }, requestTimeoutMs);
        const finish = (error, result) => {
          if (settled) return;
          settled = true; clearTimeout(timer);
          if (error) reject(error); else resolve({ delivered: true, diagnostic: result });
        };
        try {
          req = request(target, { method: 'POST', agent: false,
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
              'X-Betting-Hub-Event': 'bet.sent', 'Idempotency-Key': deliveryId,
              ...(secret ? { 'X-Webhook-Secret': secret } : {}) },
            lookup(_host, options, callback) { callback(null, options.all ? [address] : address.address, address.family); },
          }, response => {
            stage = 'http';
            // Redirects are failures; never forward a bet to an unvalidated URL.
            if (response.statusCode >= 200 && response.statusCode < 300) finish(null, diagnostic('complete', 'OK', { httpStatus: response.statusCode }));
            else finish(failure(`Webhook returned HTTP ${response.statusCode}.`, 'http', `HTTP_${response.statusCode}`, { httpStatus: response.statusCode }));
            response.destroy();
          });
          req.on('socket', socket => {
            socket.once('connect', () => { stage = 'tls'; });
            socket.once('secureConnect', () => { stage = 'request'; });
          });
          req.on('error', error => {
            const code = errorCode(error, 'NETWORK_ERROR');
            const failedStage = /^(?:ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_)/.test(code) ? 'tls' : stage;
            finish(failure(`Webhook ${failedStage} failed for ${hostname} (${code}). Retry uses the same delivery ID.`, failedStage, code,
              { syscall: error?.syscall, errno: error?.errno }));
          });
          req.end(body);
        } catch (error) { finish(failure('Webhook delivery could not be started.', stage, errorCode(error, 'REQUEST_START_ERROR'), { syscall: error?.syscall, errno: error?.errno })); }
      });
    },
  };
}
module.exports = { createWebhookDelivery, webhookUrl, publicAddress };
