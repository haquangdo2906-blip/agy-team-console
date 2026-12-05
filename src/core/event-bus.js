'use strict';

const { EventEmitter } = require('node:events');
const { stripSensitiveFields, redactSecrets } = require('./redact');

const STATE_EVENTS = Object.freeze([
  'cockpit:changed',
  'cockpit:switched',
  'cockpit:error',
  'task:progress',
  'nick:updated',
]);

const COCKPIT_EVENT_ALLOWED_KEYS = new Map([
  [
    'cockpit:changed',
    new Set([
      'source',
      'event',
      'reason',
      'version',
      'platform',
      'operation',
      'accountId',
      'account_id',
      'currentAccountId',
      'current_account_id',
      'updatedAt',
      'refreshedAt',
    ]),
  ],
  [
    'cockpit:switched',
    new Set([
      'source',
      'event',
      'operation',
      'accountId',
      'account_id',
      'currentAccountId',
      'current_account_id',
      'email',
      'label',
    ]),
  ],
  [
    'cockpit:error',
    new Set([
      'source',
      'event',
      'operation',
      'accountId',
      'account_id',
      'error',
      'message',
      'code',
    ]),
  ],
]);

const bus = new EventEmitter();
bus.setMaxListeners(50);

function redactStringsDeep(value, seen = new WeakSet()) {
  if (typeof value === 'string') return redactSecrets(value);
  if (value == null || typeof value !== 'object') return value;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array || value instanceof Date || value instanceof RegExp) {
    return value;
  }
  if (seen.has(value)) return undefined;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactStringsDeep(item, seen));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = redactStringsDeep(v, seen);
  }
  return out;
}

function applyEventAllowlist(eventName, obj) {
  const allowed = COCKPIT_EVENT_ALLOWED_KEYS.get(eventName);
  if (!allowed || !obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = {};
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
      out[key] = obj[key];
    }
  }
  return out;
}

function sanitizeEventPayload(payload, eventName = '') {
  if (payload == null) return null;
  if (typeof payload === 'string') return redactSecrets(payload);
  if (typeof payload === 'object') {
    const stripped = stripSensitiveFields(payload);
    const deepRedacted = redactStringsDeep(stripped);
    return applyEventAllowlist(eventName, deepRedacted);
  }
  return payload;
}

/**
 * Emit a deep-redacted, allowlist-filtered state event on the shared singleton EventEmitter.
 */
function emitStateEvent(eventName, payload = {}) {
  const cleanName = typeof eventName === 'string' ? eventName.trim() : '';
  if (!cleanName) return false;
  const safePayload = sanitizeEventPayload(payload, cleanName);
  const envelope = {
    type: cleanName,
    event: cleanName,
    payload: safePayload,
    timestamp: new Date().toISOString(),
  };
  bus.emit(cleanName, safePayload);
  bus.emit('state:event', envelope);
  return true;
}

/**
 * Subscribe to a specific state event (`onStateEvent('cockpit:changed', cb)`)
 * or all state events (`onStateEvent(cb)`). Returns an unsubscribe function.
 */
function onStateEvent(eventNameOrCb, maybeCb) {
  if (typeof eventNameOrCb === 'function') {
    const cb = eventNameOrCb;
    bus.on('state:event', cb);
    return () => bus.off('state:event', cb);
  }
  const cleanName = typeof eventNameOrCb === 'string' ? eventNameOrCb.trim() : '';
  if (!cleanName || typeof maybeCb !== 'function') {
    return () => {};
  }
  bus.on(cleanName, maybeCb);
  return () => bus.off(cleanName, maybeCb);
}

module.exports = {
  STATE_EVENTS,
  COCKPIT_EVENT_ALLOWED_KEYS,
  bus,
  sanitizeEventPayload,
  emitStateEvent,
  onStateEvent,
};
