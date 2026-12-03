const { isIP } = require('node:net');

const stages = new Set(['validation', 'configuration', 'dns', 'connect', 'tls', 'request', 'http', 'complete', 'unknown']);
const codes = new Set(['OK', 'INVALID_URL', 'INVALID_SECRET', 'BLOCKED_ADDRESS', 'NO_DNS_ADDRESSES', 'DNS_TIMEOUT',
  'DNS_LOOKUP_ERROR', 'REQUEST_TIMEOUT', 'REQUEST_START_ERROR', 'NETWORK_ERROR', 'CONFIGURATION_ERROR', 'INTERNAL_ERROR',
  'ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NONAME', 'ENODATA', 'ECANCELLED', 'ENOTIMP', 'EREFUSED', 'ESERVFAIL',
  'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'ETIMEOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN',
  'EPIPE', 'EPROTO', 'EACCES', 'EPERM', 'EADDRNOTAVAIL', 'ERR_SOCKET_CLOSED', 'ERR_STREAM_DESTROYED',
  'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_HANDSHAKE_TIMEOUT', 'ERR_SSL_WRONG_VERSION_NUMBER', 'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR']);
const syscalls = new Set(['getaddrinfo', 'getnameinfo', 'queryA', 'queryAaaa', 'connect', 'read', 'write']);
function errorCode(error, fallback) {
  return codes.has(error?.code) ? error.code : fallback;
}
function sanitizeWebhookDiagnostic(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) input = {};
  const result = { stage: stages.has(input.stage) ? input.stage : 'unknown',
    code: codes.has(input.code) || (typeof input.code === 'string' && /^HTTP_[1-5]\d\d$/.test(input.code)) ? input.code : 'INTERNAL_ERROR' };
  if (typeof input.hostname === 'string' && input.hostname.length <= 253 && /^[a-zA-Z0-9.:-]+$/.test(input.hostname)) result.hostname = input.hostname;
  for (const name of ['elapsedMs', 'dnsElapsedMs', 'timeoutMs']) if (Number.isFinite(input[name]) && input[name] >= 0) result[name] = Math.round(input[name]);
  if (Number.isInteger(input.port) && input.port > 0 && input.port <= 65535) result.port = input.port;
  if (Number.isInteger(input.httpStatus) && input.httpStatus >= 100 && input.httpStatus <= 599) result.httpStatus = input.httpStatus;
  if (syscalls.has(input.syscall)) result.syscall = input.syscall;
  if (Number.isInteger(input.errno) && Math.abs(input.errno) <= 2147483647) result.errno = input.errno;
  if (typeof input.secretConfigured === 'boolean') result.secretConfigured = input.secretConfigured;
  if (typeof input.selectedAddress === 'string' && isIP(input.selectedAddress)) result.selectedAddress = input.selectedAddress;
  if (Array.isArray(input.addresses)) result.addresses = input.addresses.filter(item => typeof item?.address === 'string' && isIP(item.address)).slice(0, 16)
    .map(item => ({ address: item.address, family: isIP(item.address) }));
  return result;
}
module.exports = { errorCode, sanitizeWebhookDiagnostic };
