'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { redactSecrets } = require('../core/redact');
const { sanitizeEmail } = require('../core/schema');

const OAUTH_SENTINEL_KEY = 'oauthTokenInfoSentinelKey';
const USER_STATUS_SENTINEL_KEY = 'userStatusSentinelKey';
const ENTERPRISE_PREFS_SENTINEL_KEY = 'enterprisePreferencesSentinelKey';

let cachedDatabaseSync = undefined;
function getSqliteDatabaseSync() {
  if (cachedDatabaseSync !== undefined) return cachedDatabaseSync;
  try {
    const mod = require('node:sqlite');
    cachedDatabaseSync = mod && typeof mod.DatabaseSync === 'function' ? mod.DatabaseSync : null;
  } catch {
    cachedDatabaseSync = null;
  }
  return cachedDatabaseSync;
}

/* ---------- Pure JS Protobuf Wire Format Helpers ---------- */

function encodeVarint(value) {
  let v = typeof value === 'bigint' ? value : BigInt(Math.trunc(Number(value) || 0));
  if (v < 0n) v = BigInt.asUintN(64, v);
  const out = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}

function encodeVarintField(fieldNum, value) {
  const tag = (BigInt(fieldNum) << 3n) | 0n;
  return Buffer.concat([encodeVarint(tag), encodeVarint(value)]);
}

function encodeLenDelimField(fieldNum, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data || '');
  const tag = (BigInt(fieldNum) << 3n) | 2n;
  return Buffer.concat([encodeVarint(tag), encodeVarint(buf.length), buf]);
}

function encodeStringField(fieldNum, str) {
  return encodeLenDelimField(fieldNum, Buffer.from(String(str ?? ''), 'utf8'));
}

function readVarint(buf, offset = 0) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || '');
  let pos = offset;
  let result = 0n;
  let shift = 0n;
  while (pos < b.length) {
    const byte = b[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      const numVal = result <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(result) : result;
      return { value: numVal, bigValue: result, nextOffset: pos, offset: pos };
    }
    shift += 7n;
    if (shift > 63n) {
      throw new Error('Protobuf varint overflow');
    }
  }
  throw new Error('Unexpected EOF while reading protobuf varint');
}

function skipField(buf, offset, wireType) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || '');
  if (wireType === 0) {
    return readVarint(b, offset).nextOffset;
  }
  if (wireType === 1) {
    if (offset + 8 > b.length) throw new Error('Unexpected EOF skipping 64-bit field');
    return offset + 8;
  }
  if (wireType === 2) {
    const { value: len, nextOffset } = readVarint(b, offset);
    const lenNum = Number(len);
    if (lenNum < 0 || nextOffset + lenNum > b.length) {
      throw new Error('Unexpected EOF skipping length-delimited field');
    }
    return nextOffset + lenNum;
  }
  if (wireType === 3) {
    let pos = offset;
    while (pos < b.length) {
      const tag = readVarint(b, pos);
      pos = tag.nextOffset;
      const innerWire = Number(tag.bigValue & 7n);
      if (innerWire === 4) return pos;
      pos = skipField(b, pos, innerWire);
    }
    throw new Error('Unexpected EOF skipping group field');
  }
  if (wireType === 4) {
    return offset;
  }
  if (wireType === 5) {
    if (offset + 4 > b.length) throw new Error('Unexpected EOF skipping 32-bit field');
    return offset + 4;
  }
  throw new Error(`Unsupported protobuf wire type: ${wireType}`);
}

function decodeTopicBuf(input) {
  if (!input) return Buffer.alloc(0);
  if (Buffer.isBuffer(input)) {
    const str = input.toString('utf8').trim();
    if (input.length > 0 && input[0] !== 0x0a && /^[A-Za-z0-9+/=]+$/.test(str) && str.length % 4 === 0) {
      try {
        return Buffer.from(str, 'base64');
      } catch {
        return input;
      }
    }
    return input;
  }
  if (input instanceof Uint8Array) {
    return decodeTopicBuf(Buffer.from(input));
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return Buffer.alloc(0);
    return Buffer.from(trimmed, 'base64');
  }
  return Buffer.alloc(0);
}

function extractTopicEntryKey(entryBytes) {
  let pos = 0;
  while (pos < entryBytes.length) {
    const tag = readVarint(entryBytes, pos);
    pos = tag.nextOffset;
    const fieldNum = Number(tag.bigValue >> 3n);
    const wireType = Number(tag.bigValue & 7n);
    if (fieldNum === 1 && wireType === 2) {
      const lenRes = readVarint(entryBytes, pos);
      const len = Number(lenRes.value);
      return entryBytes.subarray(lenRes.nextOffset, lenRes.nextOffset + len).toString('utf8');
    }
    pos = skipField(entryBytes, pos, wireType);
  }
  return null;
}

function extractTopicEntryValue(entryBytes) {
  let pos = 0;
  while (pos < entryBytes.length) {
    const tag = readVarint(entryBytes, pos);
    pos = tag.nextOffset;
    const fieldNum = Number(tag.bigValue >> 3n);
    const wireType = Number(tag.bigValue & 7n);
    if (fieldNum === 2 && wireType === 2) {
      const lenRes = readVarint(entryBytes, pos);
      const len = Number(lenRes.value);
      const wrapper = entryBytes.subarray(lenRes.nextOffset, lenRes.nextOffset + len);
      let wPos = 0;
      while (wPos < wrapper.length) {
        const wTag = readVarint(wrapper, wPos);
        wPos = wTag.nextOffset;
        const wField = Number(wTag.bigValue >> 3n);
        const wWire = Number(wTag.bigValue & 7n);
        if (wField === 1 && wWire === 2) {
          const innerLen = readVarint(wrapper, wPos);
          return wrapper
            .subarray(innerLen.nextOffset, innerLen.nextOffset + Number(innerLen.value))
            .toString('utf8');
        }
        wPos = skipField(wrapper, wPos, wWire);
      }
      return wrapper.toString('utf8');
    }
    pos = skipField(entryBytes, pos, wireType);
  }
  return null;
}

/**
 * Remove all `Topic` field-1 entries matching `targetKey` from protobuf bytes.
 */
function removeUnifiedTopicEntry(existingData, targetKey) {
  const buf = decodeTopicBuf(existingData);
  if (!buf.length) return Buffer.alloc(0);
  const keptChunks = [];
  let pos = 0;
  while (pos < buf.length) {
    const fieldStart = pos;
    const tag = readVarint(buf, pos);
    pos = tag.nextOffset;
    const fieldNum = Number(tag.bigValue >> 3n);
    const wireType = Number(tag.bigValue & 7n);
    if (fieldNum === 1 && wireType === 2) {
      const lenRes = readVarint(buf, pos);
      const len = Number(lenRes.value);
      const fieldEnd = lenRes.nextOffset + len;
      if (fieldEnd > buf.length) break;
      const entryBytes = buf.subarray(lenRes.nextOffset, fieldEnd);
      let entryKey = null;
      try {
        entryKey = extractTopicEntryKey(entryBytes);
      } catch {
        entryKey = null;
      }
      if (entryKey !== targetKey) {
        keptChunks.push(buf.subarray(fieldStart, fieldEnd));
      }
      pos = fieldEnd;
    } else {
      const nextPos = skipField(buf, pos, wireType);
      keptChunks.push(buf.subarray(fieldStart, nextPos));
      pos = nextPos;
    }
  }
  return Buffer.concat(keptChunks);
}

/**
 * Create a serialized `Topic` protobuf containing a single `{ key, value }` entry.
 */
function createUnifiedTopicEntry(key, valueOrBase64) {
  const valueStr = Buffer.isBuffer(valueOrBase64)
    ? valueOrBase64.toString('base64')
    : valueOrBase64 instanceof Uint8Array
    ? Buffer.from(valueOrBase64).toString('base64')
    : String(valueOrBase64 ?? '');
  const entryValueMsg = encodeStringField(1, valueStr);
  const entryMsg = Buffer.concat([
    encodeStringField(1, String(key)),
    encodeLenDelimField(2, entryValueMsg),
  ]);
  return encodeLenDelimField(1, entryMsg);
}

function isPersonalGmail(email) {
  if (!email || typeof email !== 'string') return false;
  const lower = email.trim().toLowerCase();
  return lower.endsWith('@gmail.com') || lower.endsWith('@googlemail.com');
}

function resolveEffectiveIsGcpTos(email, rawIsGcpTos) {
  if (isPersonalGmail(email)) return false;
  return Boolean(rawIsGcpTos);
}

/**
 * Build serialized `OAuthTokenInfo` protobuf bytes.
 * Accepts either `(accessToken, refreshToken, expiryTimestamp, options)` or `({ accessToken, refreshToken, expiryTimestamp, ... })`.
 */
function createOauthInfoWithMetadata(accessTokenOrOpts, refreshTokenArg, expiryArg, extraArg = {}) {
  let opts;
  if (accessTokenOrOpts && typeof accessTokenOrOpts === 'object' && !Buffer.isBuffer(accessTokenOrOpts)) {
    opts = accessTokenOrOpts;
  } else {
    const baseExtra = extraArg && typeof extraArg === 'object' ? extraArg : {};
    opts = {
      ...baseExtra,
      accessToken: accessTokenOrOpts,
      refreshToken: refreshTokenArg,
      expiryTimestamp: expiryArg,
    };
  }

  const accessToken = String(opts.accessToken || opts.access_token || '').trim();
  const refreshToken = String(opts.refreshToken || opts.refresh_token || '').trim();
  const tokenType = String(opts.tokenType || opts.token_type || 'Bearer').trim() || 'Bearer';
  const rawExpiry = opts.expiryTimestamp ?? opts.expiry_timestamp ?? opts.expiresAt ?? opts.expires_at ?? 0;
  let expirySec = 0;
  if (typeof rawExpiry === 'number' && Number.isFinite(rawExpiry) && rawExpiry > 0) {
    expirySec = rawExpiry >= 1e12 ? Math.floor(rawExpiry / 1000) : Math.floor(rawExpiry);
  } else if (typeof rawExpiry === 'string' && rawExpiry.trim()) {
    const parsed = /^\d+$/.test(rawExpiry.trim()) ? Number(rawExpiry.trim()) : Date.parse(rawExpiry.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      expirySec = parsed >= 1e12 ? Math.floor(parsed / 1000) : Math.floor(parsed);
    }
  }

  const chunks = [];
  if (accessToken) chunks.push(encodeStringField(1, accessToken));
  if (tokenType) chunks.push(encodeStringField(2, tokenType));
  if (refreshToken) chunks.push(encodeStringField(3, refreshToken));
  if (expirySec > 0) {
    const tsMsg = encodeVarintField(1, expirySec);
    chunks.push(encodeLenDelimField(4, tsMsg));
  }
  return Buffer.concat(chunks);
}

function readRefreshTokenFromOauthBytes(oauthBuf) {
  if (!oauthBuf || !oauthBuf.length) return null;
  let pos = 0;
  while (pos < oauthBuf.length) {
    const tag = readVarint(oauthBuf, pos);
    pos = tag.nextOffset;
    const fieldNum = Number(tag.bigValue >> 3n);
    const wireType = Number(tag.bigValue & 7n);
    if (fieldNum === 3 && wireType === 2) {
      const lenRes = readVarint(oauthBuf, pos);
      const len = Number(lenRes.value);
      if (lenRes.nextOffset + len <= oauthBuf.length) {
        const tok = oauthBuf.subarray(lenRes.nextOffset, lenRes.nextOffset + len).toString('utf8').trim();
        return tok || null;
      }
      return null;
    }
    pos = skipField(oauthBuf, pos, wireType);
  }
  return null;
}

/**
 * Extract `refresh_token` from `antigravityUnifiedStateSync.oauthToken` value (base64 or protobuf bytes).
 */
function extractRefreshTokenFromUnifiedOauthToken(rawValue) {
  if (!rawValue) return null;
  try {
    const topicBuf = decodeTopicBuf(rawValue);
    if (!topicBuf.length) return null;
    let fallbackInner = null;
    let pos = 0;
    while (pos < topicBuf.length) {
      const tag = readVarint(topicBuf, pos);
      pos = tag.nextOffset;
      const fieldNum = Number(tag.bigValue >> 3n);
      const wireType = Number(tag.bigValue & 7n);
      if (fieldNum === 1 && wireType === 2) {
        const lenRes = readVarint(topicBuf, pos);
        const len = Number(lenRes.value);
        const fieldEnd = lenRes.nextOffset + len;
        if (fieldEnd > topicBuf.length) break;
        const entryBytes = topicBuf.subarray(lenRes.nextOffset, fieldEnd);
        const key = extractTopicEntryKey(entryBytes);
        const valStr = extractTopicEntryValue(entryBytes);
        if (valStr) {
          const innerBuf = Buffer.from(valStr, 'base64');
          if (key === OAUTH_SENTINEL_KEY) {
            return readRefreshTokenFromOauthBytes(innerBuf);
          }
          if (!fallbackInner) fallbackInner = innerBuf;
        }
        pos = fieldEnd;
      } else {
        pos = skipField(topicBuf, pos, wireType);
      }
    }
    if (fallbackInner) {
      return readRefreshTokenFromOauthBytes(fallbackInner);
    }
    // Fallback if raw OAuthInfo bytes were passed directly instead of Topic wrapper
    return readRefreshTokenFromOauthBytes(topicBuf);
  } catch {
    return null;
  }
}

function buildUserStatusProtoBytes({ email, name, subscriptionTier, projectId, isGcpTos }) {
  const chunks = [];
  if (name) chunks.push(encodeStringField(1, name));
  if (email) chunks.push(encodeStringField(2, email));
  if (subscriptionTier) chunks.push(encodeStringField(3, subscriptionTier));
  if (projectId) chunks.push(encodeStringField(4, projectId));
  chunks.push(encodeVarintField(5, isGcpTos ? 1 : 0));
  return Buffer.concat(chunks);
}

function buildEnterprisePreferencesProtoBytes({ projectId, isGcpTos }) {
  const chunks = [encodeVarintField(1, isGcpTos ? 1 : 0)];
  if (projectId) chunks.push(encodeStringField(2, projectId));
  return Buffer.concat(chunks);
}

function defaultAntigravityTemplateDbPath() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Antigravity', 'User', 'globalStorage', 'state.vscdb');
}

function resolveProfileStateDbPath(profileDir) {
  if (!profileDir || typeof profileDir !== 'string' || !profileDir.trim()) {
    throw new Error('Thư mục hồ sơ Antigravity không hợp lệ');
  }
  return path.join(path.resolve(profileDir.trim()), 'User', 'globalStorage', 'state.vscdb');
}

/**
 * Ensure `<profileDir>/User/globalStorage/state.vscdb` exists with `ItemTable` schema.
 * Copies the base `state.vscdb` template if present, or creates a clean SQLite database.
 */
function ensureStateDbForProfile(profileDir, options = {}) {
  const DatabaseSync = getSqliteDatabaseSync();
  if (!DatabaseSync) {
    throw new Error('Runtime hiện tại không hỗ trợ node:sqlite DatabaseSync');
  }
  const dbPath = resolveProfileStateDbPath(profileDir);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  if (!fs.existsSync(dbPath)) {
    const templatePath =
      options && options.templateDbPath !== undefined
        ? options.templateDbPath
        : defaultAntigravityTemplateDbPath();
    if (
      options.copyTemplate !== false &&
      templatePath &&
      typeof templatePath === 'string' &&
      fs.existsSync(templatePath)
    ) {
      try {
        if (fs.statSync(templatePath).isFile()) {
          fs.copyFileSync(templatePath, dbPath);
        }
      } catch {
        // Fall through to clean DB creation
      }
    }
  }

  let db = null;
  try {
    db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);');
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close error
      }
    }
  }
  return dbPath;
}

function upsertUnifiedTopicKey(db, dbKey, sentinelKey, innerProtoBytes) {
  let existingRaw = null;
  try {
    const row = db.prepare('SELECT value FROM ItemTable WHERE key = ?').get(dbKey);
    if (row && row.value != null) existingRaw = row.value;
  } catch {
    existingRaw = null;
  }
  let stripped = Buffer.alloc(0);
  if (existingRaw) {
    try {
      stripped = removeUnifiedTopicEntry(existingRaw, sentinelKey);
    } catch {
      stripped = Buffer.alloc(0);
    }
  }
  const entryBytes = createUnifiedTopicEntry(sentinelKey, innerProtoBytes.toString('base64'));
  const combinedB64 = Buffer.concat([stripped, entryBytes]).toString('base64');
  db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run(dbKey, combinedB64);
}

function resolveTierProtoLabel(subscriptionTier) {
  if (!subscriptionTier) return '';
  const raw = String(subscriptionTier).trim();
  if (!raw) return '';
  const upper = raw.toUpperCase();
  if (upper === 'ULTRA') return 'g1-ultra-tier';
  if (upper === 'PRO' || upper === 'PLUS') return 'g1-pro-tier';
  if (upper === 'FREE') return 'free-tier';
  return raw;
}

/**
 * Inject an Antigravity OAuth account into an isolated profile's `state.vscdb`
 * inside an atomic SQLite transaction (`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`).
 */
function injectAccountToProfile(profileDir, account, options = {}) {
  if (!account || typeof account !== 'object') {
    throw new Error('Dữ liệu tài khoản bơm vào state.vscdb không hợp lệ');
  }
  const email = sanitizeEmail(account.email);
  const name = account.name != null && String(account.name).trim() ? String(account.name).trim() : null;
  const accessToken = String(account.accessToken || account.access_token || '').trim();
  const refreshToken = String(account.refreshToken || account.refresh_token || '').trim();
  if (!accessToken && !refreshToken) {
    throw new Error('Tài khoản thiếu access_token / refresh_token để bơm vào hồ sơ cô lập');
  }

  const isGcpTos = resolveEffectiveIsGcpTos(email, account.isGcpTos ?? account.is_gcp_tos);
  const projectId = account.projectId || account.project_id || null;
  const subscriptionTier = account.subscriptionTier || account.subscription_tier || account.planTier || account.plan_type || null;

  const dbPath = ensureStateDbForProfile(profileDir, options);
  const DatabaseSync = getSqliteDatabaseSync();
  let db = null;
  try {
    db = new DatabaseSync(dbPath);
    db.exec('BEGIN IMMEDIATE;');
    let committed = false;
    try {
      db.exec('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);');

      const oauthBytes = createOauthInfoWithMetadata({
        accessToken,
        refreshToken,
        tokenType: account.tokenType || account.token_type || 'Bearer',
        expiryTimestamp: account.expiryTimestamp ?? account.expiry_timestamp ?? account.expiresAt ?? account.expires_at ?? 0,
      });
      upsertUnifiedTopicKey(db, 'antigravityUnifiedStateSync.oauthToken', OAUTH_SENTINEL_KEY, oauthBytes);

      const userStatusBytes = buildUserStatusProtoBytes({
        email,
        name,
        subscriptionTier,
        projectId,
        isGcpTos,
      });
      upsertUnifiedTopicKey(db, 'antigravityUnifiedStateSync.userStatus', USER_STATUS_SENTINEL_KEY, userStatusBytes);

      const enterprisePrefsBytes = buildEnterprisePreferencesProtoBytes({
        projectId,
        isGcpTos,
      });
      upsertUnifiedTopicKey(
        db,
        'antigravityUnifiedStateSync.enterprisePreferences',
        ENTERPRISE_PREFS_SENTINEL_KEY,
        enterprisePrefsBytes
      );

      db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run('antigravityOnboarding', 'true');

      if (email) {
        const tierLabel = resolveTierProtoLabel(subscriptionTier);
        const tierProtoStr = tierLabel ? encodeStringField(1, tierLabel).toString('base64') : '';
        const authMeta = JSON.stringify({
          name: name || email,
          email,
          userStatusProtoBinaryBase64: tierProtoStr,
        });
        db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run('antigravityAuthStatus', authMeta);
      }

      db.exec('COMMIT;');
      committed = true;
    } catch (txErr) {
      if (!committed) {
        try {
          db.exec('ROLLBACK;');
        } catch {
          // ignore rollback error
        }
      }
      throw txErr;
    }

    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // ignore if not in WAL mode
    }

    return {
      ok: true,
      dbPath,
      email,
      isGcpTos,
    };
  } catch (err) {
    throw new Error(`Không bơm được tài khoản vào state.vscdb: ${redactSecrets(err && err.message)}`);
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close error
      }
    }
  }
}

/**
 * Read `refresh_token` from `antigravityUnifiedStateSync.oauthToken` in an existing `state.vscdb`.
 */
function extractRefreshTokenFromVscdb(dbPath) {
  if (!dbPath || typeof dbPath !== 'string' || !fs.existsSync(dbPath)) return null;
  const DatabaseSync = getSqliteDatabaseSync();
  if (!DatabaseSync) return null;
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare("SELECT value FROM ItemTable WHERE key = 'antigravityUnifiedStateSync.oauthToken'").get();
    if (!row || row.value == null) return null;
    return extractRefreshTokenFromUnifiedOauthToken(row.value);
  } catch {
    return null;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close error
      }
    }
  }
}

module.exports = {
  OAUTH_SENTINEL_KEY,
  USER_STATUS_SENTINEL_KEY,
  ENTERPRISE_PREFS_SENTINEL_KEY,
  encodeVarint,
  encodeVarintField,
  encodeLenDelimField,
  encodeStringField,
  readVarint,
  skipField,
  removeUnifiedTopicEntry,
  createUnifiedTopicEntry,
  createOauthInfoWithMetadata,
  extractRefreshTokenFromUnifiedOauthToken,
  ensureStateDbForProfile,
  injectAccountToProfile,
  extractRefreshTokenFromVscdb,
};
