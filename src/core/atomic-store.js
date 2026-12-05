'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAX_RENAME_ATTEMPTS = 6;
const writeLocks = new Map();

function makeTmpPath(file) {
  return `${file}.tmp.${process.pid}.${crypto.randomUUID()}`;
}

function isRetryableRenameError(err) {
  return Boolean(err && (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'EBUSY'));
}

function sleepSync(ms) {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // fallback spin if Atomics.wait is unavailable
    }
  }
}

function lockKeyForPath(file) {
  const resolved = path.resolve(String(file));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Serialize async operations targeting the same file path through an in-process mutex.
 */
function withFileLock(file, fn) {
  const key = lockKeyForPath(file);
  const prev = writeLocks.get(key) || Promise.resolve();
  const next = prev.then(() => fn(key), () => fn(key));
  const settled = next.then(
    () => {
      if (writeLocks.get(key) === settled) {
        writeLocks.delete(key);
      }
    },
    () => {
      if (writeLocks.get(key) === settled) {
        writeLocks.delete(key);
      }
    }
  );
  writeLocks.set(key, settled);
  return next;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeTextAtomic(file, content, options = {}) {
  const target = path.resolve(String(file));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = makeTmpPath(target);
  const writeOpts = { encoding: options.encoding || 'utf8' };
  if (options.mode !== undefined) writeOpts.mode = options.mode;
  fs.writeFileSync(tmp, content, writeOpts);
  for (let attempt = 1; attempt <= MAX_RENAME_ATTEMPTS; attempt++) {
    try {
      fs.renameSync(tmp, target);
      return;
    } catch (err) {
      if (isRetryableRenameError(err) && attempt < MAX_RENAME_ATTEMPTS) {
        sleepSync(15 * attempt);
        continue;
      }
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  }
}

async function writeTextAtomicAsyncUnlocked(file, content, options = {}) {
  const target = path.resolve(String(file));
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const tmp = makeTmpPath(target);
  const writeOpts = { encoding: options.encoding || 'utf8' };
  if (options.mode !== undefined) writeOpts.mode = options.mode;
  await fs.promises.writeFile(tmp, content, writeOpts);
  for (let attempt = 1; attempt <= MAX_RENAME_ATTEMPTS; attempt++) {
    try {
      await fs.promises.rename(tmp, target);
      return;
    } catch (err) {
      if (isRetryableRenameError(err) && attempt < MAX_RENAME_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, 15 * attempt));
        continue;
      }
      try {
        await fs.promises.unlink(tmp);
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  }
}

async function writeTextAtomicAsync(file, content, options = {}) {
  const target = path.resolve(String(file));
  return withFileLock(target, () => writeTextAtomicAsyncUnlocked(target, content, options));
}

function writeJson(file, data, options = {}) {
  const payload = JSON.stringify(data, null, 2) + '\n';
  writeTextAtomic(file, payload, options);
}

function writeJsonAsync(file, data, options = {}) {
  const payload = JSON.stringify(data, null, 2) + '\n';
  return writeTextAtomicAsync(file, payload, options);
}

module.exports = {
  MAX_RENAME_ATTEMPTS,
  makeTmpPath,
  isRetryableRenameError,
  withFileLock,
  readJson,
  writeTextAtomic,
  writeTextAtomicAsyncUnlocked,
  writeTextAtomicAsync,
  writeJson,
  writeJsonAsync,
};
