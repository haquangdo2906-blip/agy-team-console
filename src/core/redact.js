'use strict';

const SENSITIVE_KEYS = new Set([
  'auth_token',
  'authtoken',
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'id_token',
  'idtoken',
  'oauth_token',
  'oauthtoken',
  'api_key',
  'apikey',
  'openai_api_key',
  'client_secret',
  'csrf_token',
  'csrftoken',
  'x-codeium-csrf-token',
  'gh_token',
  'private_key',
  'privatekey',
  'session_token',
  'sessiontoken',
  'secret',
  'password',
  'token',
  'tokens',
]);

/**
 * Redact API keys, OAuth/JWT/CSRF/GitHub tokens, Bearer headers, and passwords from freeform text.
 */
function redactSecrets(text) {
  if (text == null) return '';
  let out = String(text);
  out = out.replace(/github_pat_[A-Za-z0-9_]{12,}/g, '••••');
  out = out.replace(/gh[pousr]_[A-Za-z0-9_]{12,}/g, '••••');
  out = out.replace(/sk-(?:proj-)?[A-Za-z0-9_-]{12,}/g, '••••');
  out = out.replace(/AIza[0-9A-Za-z_-]{16,}/g, '••••');
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1••••');
  out = out.replace(/(GH_TOKEN\s*[:=]\s*)\S+/gi, '$1••••');
  out = out.replace(/(password\s*["':=]+\s*)[^\s"',}]+/gi, '$1••••');
  out = out.replace(
    /((?:api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|oauth[_-]?token|csrf[_-]?token|x-codeium-csrf-token|client[_-]?secret|csrfToken|secret)\s*["':=]+\s*)[^\s"',}]+/gi,
    '$1••••'
  );
  out = out.replace(/(key=)[^\s&#"']+/gi, '$1••••');
  return out;
}

/**
 * Recursively strip sensitive credential keys from plain objects and arrays.
 */
function stripSensitiveFields(value, seen = new WeakSet()) {
  if (value == null || typeof value !== 'object') return value;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array || value instanceof Date || value instanceof RegExp) {
    return value;
  }
  if (seen.has(value)) return undefined;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => stripSensitiveFields(item, seen));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEYS.has(String(k).toLowerCase())) continue;
    out[k] = stripSensitiveFields(v, seen);
  }
  return out;
}

/**
 * Format an Error or arbitrary value into a redacted single-line message.
 */
function redactError(err, fallback = 'Unknown error') {
  if (!err) return fallback;
  const raw = typeof err === 'string' ? err : err.message || String(err);
  const cleaned = redactSecrets(raw);
  return cleaned || fallback;
}

module.exports = {
  SENSITIVE_KEYS,
  redactSecrets,
  redactText: redactSecrets,
  stripSensitiveFields,
  redactError,
};
