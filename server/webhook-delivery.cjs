const https = require('node:https');
const dns = require('node:dns/promises');
const { BlockList, isIP } = require('node:net');
const { validateWebhookSecret } = require('./webhook-secret.cjs');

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

function createWebhookDelivery({ lookup = dns.lookup, request = https.request } = {}) {
  return {
    async send({ url, deliveryId, payload, secret }) {
      if (secret !== undefined && secret !== '') validateWebhookSecret(secret);
      const target = new URL(webhookUrl(url));
      const hostname = target.hostname.replace(/^\[|\]$/g, '');
      let addresses, lookupTimer;
      try { addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await Promise.race([
        lookup(hostname, { all: true, verbatim: true }),
        new Promise((_, reject) => { lookupTimer = setTimeout(() => reject(new Error('DNS timeout')), 3000); }),
      ]); }
      catch { throw fail('Webhook hostname could not be resolved.', 502); }
      finally { clearTimeout(lookupTimer); }
      if (!addresses.length || addresses.some(item => !publicAddress(item.address))) throw fail('Webhook must resolve only to public internet addresses.');
      // Pin the validated address for this connection, including after DNS changes.
      const address = addresses[0];
      const body = JSON.stringify(payload);
      return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          finish(fail('Webhook delivery timed out. Retry uses the same delivery ID.', 502));
          req?.destroy();
        }, 10000);
        const finish = error => {
          if (settled) return;
          settled = true; clearTimeout(timer);
          if (error) reject(error); else resolve({ delivered: true });
        };
        let req;
        try {
          req = request(target, { method: 'POST', agent: false,
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
              'X-Betting-Hub-Event': 'bet.sent', 'Idempotency-Key': deliveryId,
              ...(secret ? { 'X-Webhook-Secret': secret } : {}) },
            lookup(_host, options, callback) { callback(null, options.all ? [address] : address.address, address.family); },
          }, response => {
            // Redirects are failures; never forward a bet to an unvalidated URL.
            finish(response.statusCode >= 200 && response.statusCode < 300 ? null : fail(`Webhook returned HTTP ${response.statusCode}.`, 502));
            response.destroy();
          });
          req.on('error', () => finish(fail('Webhook delivery could not be confirmed. Retry uses the same delivery ID.', 502)));
          req.end(body);
        } catch { finish(fail('Webhook delivery could not be started.', 502)); }
      });
    },
  };
}
module.exports = { createWebhookDelivery, webhookUrl, publicAddress };
