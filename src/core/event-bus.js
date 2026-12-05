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

const bus = new EventEmitter();
bus.setMaxListeners(50);

function sanitizeEventPayload(payload) {
  if (payload == null) return null;
  if (typeof payload === 'string') return redactSecrets(payload);
  if (typeof payload === 'object') {
    const stripped = stripSensitiveFields(payload);
    if (stripped && typeof stripped.message === 'string') {
      stripped.message = redactSecrets(stripped.message);
    }
    if (stripped && typeof stripped.error === 'string') {
      stripped.error = redactSecrets(stripped.error);
    }
    return stripped;
  }
  return payload;
}

/**
 * Emit a sanitized state event on the shared singleton EventEmitter.
 */
function emitStateEvent(eventName, payload = {}) {
  const cleanName = typeof eventName === 'string' ? eventName.trim() : '';
  if (!cleanName) return false;
  const safePayload = sanitizeEventPayload(payload);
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
  bus,
  emitStateEvent,
  onStateEvent,
};
