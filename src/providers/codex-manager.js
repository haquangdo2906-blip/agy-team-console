'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { redactSecrets } = require('../core/redact');
const { sanitizeEmail, normalizePlanTier } = require('../core/schema');
const { writeTextAtomic, writeTextAtomicAsync, writeTextAtomicAsyncUnlocked, withFileLock } = require('../core/atomic-store');

const SHARED_ASSET_DIRS = ['rules', 'skills'];
const SHARED_ASSET_FILES = ['AGENTS.md'];

function defaultAgyDataDir() {
  return process.env.AGY_TEAM_DATA || path.join(os.homedir(), '.agy-team');
}

function resolveCodexVaultDir(options = {}) {
  if (options && typeof options.vaultDir === 'string' && options.vaultDir.trim()) {
    return path.resolve(options.vaultDir.trim());
  }
  const dataDir =
    options && typeof options.dataDir === 'string' && options.dataDir.trim()
      ? path.resolve(options.dataDir.trim())
      : defaultAgyDataDir();
  return path.join(dataDir, 'codex-vault');
}

function decodeJwtPayload(jwt) {
  if (typeof jwt !== 'string' || !jwt.includes('.')) return null;
  const parts = jwt.split('.');
  if (!parts[1]) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' ? claims : null;
  } catch {
    return null;
  }
}

/**
 * Extract non-sensitive metadata (`email`, `planTier`) from a parsed Codex `auth.json`.
 */
function extractCodexAuthSafeMeta(parsed) {
  if (!parsed || typeof parsed !== 'object') return { email: null, planTier: null };
  let email =
    (typeof parsed.email === 'string' && parsed.email.trim()) ||
    (parsed.user && typeof parsed.user.email === 'string' && parsed.user.email.trim()) ||
    (parsed.account && typeof parsed.account.email === 'string' && parsed.account.email.trim()) ||
    null;
  let planTier = typeof parsed.plan_type === 'string' && parsed.plan_type.trim() ? parsed.plan_type.trim() : null;

  const tokens = parsed.tokens && typeof parsed.tokens === 'object' ? parsed.tokens : null;
  if (tokens) {
    for (const tokenKey of ['id_token', 'access_token']) {
      const claims = decodeJwtPayload(tokens[tokenKey]);
      if (!claims) continue;
      if (!email) {
        const directClaimEmail =
          (typeof claims.email === 'string' && claims.email.trim()) ||
          (claims['https://api.openai.com/profile'] &&
            typeof claims['https://api.openai.com/profile'].email === 'string' &&
            claims['https://api.openai.com/profile'].email.trim()) ||
          null;
        if (directClaimEmail) email = directClaimEmail;
      }
      if (!planTier) {
        const authNs = claims['https://api.openai.com/auth'];
        if (authNs && typeof authNs.chatgpt_plan_type === 'string' && authNs.chatgpt_plan_type.trim()) {
          planTier = authNs.chatgpt_plan_type.trim();
        }
      }
    }
  }

  return {
    email: sanitizeEmail(email),
    planTier,
  };
}

function readCodexAuthMeta(authFileOrDir) {
  if (!authFileOrDir || typeof authFileOrDir !== 'string') return { email: null, planTier: null };
  let file = authFileOrDir;
  try {
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      file = path.join(file, 'auth.json');
    }
    if (!fs.existsSync(file)) return { email: null, planTier: null };
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const meta = extractCodexAuthSafeMeta(raw);
    return {
      email: meta.email || null,
      planTier: meta.planTier ? normalizePlanTier(meta.planTier) : null,
    };
  } catch {
    return { email: null, planTier: null };
  }
}

function extractIdentitySeed(parsed, fallbackSeed = 'unknown') {
  const meta = extractCodexAuthSafeMeta(parsed);
  if (meta.email) return `email:${meta.email.toLowerCase()}`;
  const tokens = parsed && parsed.tokens && typeof parsed.tokens === 'object' ? parsed.tokens : null;
  if (tokens) {
    const idClaims = decodeJwtPayload(tokens.id_token);
    if (idClaims && typeof idClaims.sub === 'string' && idClaims.sub.trim()) {
      return `sub:${idClaims.sub.trim()}`;
    }
    const accClaims = decodeJwtPayload(tokens.access_token);
    if (accClaims && typeof accClaims.sub === 'string' && accClaims.sub.trim()) {
      return `sub:${accClaims.sub.trim()}`;
    }
    if (typeof tokens.account_id === 'string' && tokens.account_id.trim()) {
      return `acct:${tokens.account_id.trim()}`;
    }
  }
  if (parsed && typeof parsed.account_id === 'string' && parsed.account_id.trim()) {
    return `acct:${parsed.account_id.trim()}`;
  }
  return `fallback:${String(fallbackSeed)}`;
}

function snapshotKeyForAuth(parsed, fallbackSeed = 'unknown') {
  const seed = extractIdentitySeed(parsed, fallbackSeed);
  return crypto.createHash('sha256').update(seed).digest('hex');
}

function parseRefreshTimestampMs(authObj, fallbackMs = 0) {
  if (!authObj || typeof authObj !== 'object') return fallbackMs;
  const raw = authObj.last_refresh ?? authObj.lastRefresh ?? authObj.updatedAt ?? null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw >= 1e12 ? raw : raw * 1000;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw.trim());
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return fallbackMs;
}

function vaultFilePath(vaultDir, shaKey) {
  return path.join(vaultDir, `${shaKey}.json`);
}

function compareAuthFreshness(existingSnap, parsedAuth, incomingMtimeMs = 0) {
  if (!existingSnap || !existingSnap.auth || typeof existingSnap.auth !== 'object') {
    return { useVault: false, reason: 'no_vault' };
  }
  const existingTokens =
    existingSnap.auth.tokens && typeof existingSnap.auth.tokens === 'object' ? existingSnap.auth.tokens : null;
  const existingRefresh =
    existingTokens && typeof existingTokens.refresh_token === 'string' ? existingTokens.refresh_token.trim() : '';
  if (!existingRefresh) {
    return { useVault: false, reason: 'no_vault_refresh' };
  }

  const incomingTokens =
    parsedAuth && parsedAuth.tokens && typeof parsedAuth.tokens === 'object' ? parsedAuth.tokens : null;
  const incomingRefresh =
    incomingTokens && typeof incomingTokens.refresh_token === 'string' ? incomingTokens.refresh_token.trim() : '';
  if (!incomingRefresh) {
    return { useVault: true, reason: 'missing_incoming_refresh' };
  }

  const vaultExplicitTs = parseRefreshTimestampMs(existingSnap.auth, 0);
  const incomingExplicitTs = parseRefreshTimestampMs(parsedAuth, 0);
  const vaultEffectiveTs = vaultExplicitTs > 0 ? vaultExplicitTs : Number(existingSnap.lastRefreshMs || 0);
  const incomingEffectiveTs = incomingExplicitTs > 0 ? incomingExplicitTs : Number(incomingMtimeMs || 0);

  if (incomingExplicitTs > 0 && vaultExplicitTs > 0) {
    if (vaultExplicitTs > incomingExplicitTs) return { useVault: true, reason: 'newer_explicit_ts' };
    if (incomingExplicitTs > vaultExplicitTs) return { useVault: false, reason: 'incoming_newer_explicit_ts' };
    return { useVault: vaultEffectiveTs > incomingEffectiveTs, reason: 'tie_mtime' };
  }

  // When explicit timestamp is missing on one or both, compare effective timestamps (explicit OR file mtime)
  // and prefer vault on an exact timestamp tie when vault carries an explicit timestamp and incoming does not.
  if (vaultEffectiveTs > incomingEffectiveTs) {
    return { useVault: true, reason: 'newer_effective_ts' };
  }
  if (incomingEffectiveTs > vaultEffectiveTs) {
    return { useVault: false, reason: 'incoming_newer_mtime' };
  }
  if (vaultExplicitTs > 0 && incomingExplicitTs === 0) {
    return { useVault: true, reason: 'vault_has_explicit_ts' };
  }
  return { useVault: false, reason: 'same_or_incoming_fresher' };
}

function isIncomingOlderThanVault(existingSnap, parsedAuth, newLastRefreshMs) {
  return compareAuthFreshness(existingSnap, parsedAuth, newLastRefreshMs).useVault;
}

function saveCodexVaultSnapshotSync(parsedAuth, options = {}) {
  if (!parsedAuth || typeof parsedAuth !== 'object') return null;
  const vaultDir = resolveCodexVaultDir(options);
  const key = snapshotKeyForAuth(parsedAuth, options.fallbackSeed || 'default');
  const dest = vaultFilePath(vaultDir, key);
  const newLastRefreshMs = parseRefreshTimestampMs(parsedAuth, options.sourceMtimeMs || Date.now());
  const existingSnap = readCodexVaultSnapshot(key, options);
  if (isIncomingOlderThanVault(existingSnap, parsedAuth, newLastRefreshMs)) {
    return dest;
  }
  const payload = {
    version: 1,
    snapshotKey: key,
    savedAt: new Date().toISOString(),
    lastRefreshMs: newLastRefreshMs,
    auth: parsedAuth,
  };
  writeTextAtomic(dest, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
  return dest;
}

async function saveCodexVaultSnapshot(parsedAuth, options = {}) {
  if (!parsedAuth || typeof parsedAuth !== 'object') return null;
  const vaultDir = resolveCodexVaultDir(options);
  const key = snapshotKeyForAuth(parsedAuth, options.fallbackSeed || 'default');
  const dest = vaultFilePath(vaultDir, key);
  const newLastRefreshMs = parseRefreshTimestampMs(parsedAuth, options.sourceMtimeMs || Date.now());
  const existingSnap = readCodexVaultSnapshot(key, options);
  if (isIncomingOlderThanVault(existingSnap, parsedAuth, newLastRefreshMs)) {
    return dest;
  }
  const payload = {
    version: 1,
    snapshotKey: key,
    savedAt: new Date().toISOString(),
    lastRefreshMs: newLastRefreshMs,
    auth: parsedAuth,
  };
  await writeTextAtomicAsync(dest, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
  return dest;
}

function readCodexVaultSnapshot(parsedOrEmail, options = {}) {
  const vaultDir = resolveCodexVaultDir(options);
  let key;
  if (typeof parsedOrEmail === 'string') {
    if (/^[a-f0-9]{64}$/i.test(parsedOrEmail.trim())) {
      key = parsedOrEmail.trim().toLowerCase();
    } else {
      key = crypto.createHash('sha256').update(`email:${parsedOrEmail.trim().toLowerCase()}`).digest('hex');
    }
  } else if (parsedOrEmail && typeof parsedOrEmail === 'object') {
    key = snapshotKeyForAuth(parsedOrEmail, options.fallbackSeed || 'default');
  } else {
    return null;
  }
  const file = vaultFilePath(vaultDir, key);
  if (!fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || !raw.auth) return null;
    return raw;
  } catch {
    return null;
  }
}

function resolveSourceAuthInput(profileDir) {
  if (!profileDir || typeof profileDir !== 'string' || !profileDir.trim()) {
    throw new Error('Thư mục hồ sơ GPT · Codex không hợp lệ');
  }
  const srcAuthPath =
    fs.existsSync(profileDir) && fs.statSync(profileDir).isFile()
      ? path.resolve(profileDir)
      : path.resolve(profileDir, 'auth.json');

  if (!fs.existsSync(srcAuthPath)) {
    throw new Error('Hồ sơ GPT · Codex này chưa có file xác thực auth.json (hãy đăng nhập trước).');
  }

  let rawText = '';
  let parsed = null;
  let mtimeMs = Date.now();
  try {
    const st = fs.statSync(srcAuthPath);
    mtimeMs = st.mtimeMs || Date.now();
    rawText = fs.readFileSync(srcAuthPath, 'utf8');
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('File auth.json của hồ sơ GPT · Codex bị hỏng hoặc không đúng định dạng JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
    throw new Error('File auth.json của hồ sơ GPT · Codex rỗng hoặc không hợp lệ.');
  }
  return { srcAuthPath, parsed, mtimeMs };
}

function applyRotatedRefreshTokenGuard(parsed, srcMtimeMs, options = {}) {
  const vaultSnap = readCodexVaultSnapshot(parsed, options);
  if (!vaultSnap || !vaultSnap.auth || typeof vaultSnap.auth !== 'object') {
    return parsed;
  }
  const { useVault } = compareAuthFreshness(vaultSnap, parsed, srcMtimeMs);
  if (!useVault) return parsed;

  const incomingTokens = parsed.tokens && typeof parsed.tokens === 'object' ? parsed.tokens : null;
  const vaultTokens = vaultSnap.auth.tokens && typeof vaultSnap.auth.tokens === 'object' ? vaultSnap.auth.tokens : null;
  if (!vaultTokens || typeof vaultTokens.refresh_token !== 'string' || !vaultTokens.refresh_token.trim()) {
    return parsed;
  }
  return {
    ...parsed,
    ...(vaultSnap.auth.last_refresh ? { last_refresh: vaultSnap.auth.last_refresh } : {}),
    tokens: {
      ...(incomingTokens || {}),
      refresh_token: vaultTokens.refresh_token,
      ...(vaultTokens.access_token ? { access_token: vaultTokens.access_token } : {}),
      ...(vaultTokens.id_token ? { id_token: vaultTokens.id_token } : {}),
    },
  };
}

function areSamePath(a, b) {
  try {
    const realA = fs.realpathSync(a);
    const realB = fs.realpathSync(b);
    return process.platform === 'win32' ? realA.toLowerCase() === realB.toLowerCase() : realA === realB;
  } catch {
    return false;
  }
}

function performCodexSwitchCoreSync(profileDir, targetHomeDir, options = {}) {
  if (!targetHomeDir || typeof targetHomeDir !== 'string' || !targetHomeDir.trim()) {
    throw new Error('Thư mục đích ~/.codex không hợp lệ');
  }
  const { srcAuthPath, parsed: rawIncoming, mtimeMs } = resolveSourceAuthInput(profileDir);

  fs.mkdirSync(targetHomeDir, { recursive: true });
  const targetAuthPath = path.resolve(targetHomeDir, 'auth.json');
  const backupAuthPath = path.resolve(targetHomeDir, 'auth.json.bak');

  let backedUp = false;
  let outgoingVaultPath = null;
  let outgoingRaw = null;
  if (fs.existsSync(targetAuthPath)) {
    try {
      const targetStat = fs.statSync(targetAuthPath);
      outgoingRaw = fs.readFileSync(targetAuthPath, 'utf8');
      const outgoingParsed = JSON.parse(outgoingRaw);
      if (outgoingParsed && typeof outgoingParsed === 'object' && !Array.isArray(outgoingParsed)) {
        outgoingVaultPath = saveCodexVaultSnapshotSync(outgoingParsed, {
          ...options,
          sourceMtimeMs: targetStat.mtimeMs || Date.now(),
          fallbackSeed: 'outgoing',
        });
      }
    } catch {
      // ignore corrupted existing auth.json during vault snapshot
    }
  }

  const effectiveIncoming = applyRotatedRefreshTokenGuard(rawIncoming, mtimeMs, options);
  const meta = extractCodexAuthSafeMeta(effectiveIncoming);

  if (fs.existsSync(targetAuthPath) && areSamePath(srcAuthPath, targetAuthPath)) {
    const vaultPath = saveCodexVaultSnapshotSync(effectiveIncoming, { ...options, sourceMtimeMs: mtimeMs });
    return { ok: true, email: meta.email, planTier: meta.planTier, backedUp: false, vaultPath: vaultPath || outgoingVaultPath };
  }

  if (outgoingRaw !== null) {
    writeTextAtomic(backupAuthPath, outgoingRaw, { mode: 0o600 });
    backedUp = true;
  }

  const incomingVaultPath = saveCodexVaultSnapshotSync(effectiveIncoming, {
    ...options,
    sourceMtimeMs: mtimeMs,
  });

  try {
    writeTextAtomic(targetAuthPath, JSON.stringify(effectiveIncoming, null, 2) + '\n', { mode: 0o600 });
  } catch (err) {
    throw new Error(`Không ghi được auth.json sang ~/.codex: ${redactSecrets(err && err.message)}`);
  }

  return {
    ok: true,
    email: meta.email,
    planTier: meta.planTier,
    backedUp,
    vaultPath: incomingVaultPath || outgoingVaultPath,
  };
}

/**
 * Synchronous Codex auth switcher for backward compatibility with `cockpit.switchCodexAuthFromProfile`.
 * Snapshots existing `~/.codex/auth.json` into `~/.agy-team/codex-vault/<sha256>.json` (0o600) and `auth.json.bak`.
 */
function switchCodexAuthFromProfile(
  profileDir,
  targetHomeDir = path.join(os.homedir(), '.codex'),
  options = {}
) {
  return performCodexSwitchCoreSync(profileDir, targetHomeDir, options);
}

/**
 * Async Codex auth switcher serialized under a per-target-path mutex (`withFileLock`).
 */
async function switchCodexAuthAsync(
  profileDir,
  targetHomeDir = path.join(os.homedir(), '.codex'),
  options = {}
) {
  if (!targetHomeDir || typeof targetHomeDir !== 'string' || !targetHomeDir.trim()) {
    throw new Error('Thư mục đích ~/.codex không hợp lệ');
  }
  const targetAuthPath = path.resolve(targetHomeDir, 'auth.json');
  return withFileLock(targetAuthPath, async () => {
    const { srcAuthPath, parsed: rawIncoming, mtimeMs } = resolveSourceAuthInput(profileDir);

    await fs.promises.mkdir(targetHomeDir, { recursive: true });
    const backupAuthPath = path.resolve(targetHomeDir, 'auth.json.bak');

    let backedUp = false;
    let outgoingVaultPath = null;
    let outgoingRaw = null;
    if (fs.existsSync(targetAuthPath)) {
      try {
        const targetStat = await fs.promises.stat(targetAuthPath);
        outgoingRaw = await fs.promises.readFile(targetAuthPath, 'utf8');
        const outgoingParsed = JSON.parse(outgoingRaw);
        if (outgoingParsed && typeof outgoingParsed === 'object' && !Array.isArray(outgoingParsed)) {
          outgoingVaultPath = await saveCodexVaultSnapshot(outgoingParsed, {
            ...options,
            sourceMtimeMs: targetStat.mtimeMs || Date.now(),
            fallbackSeed: 'outgoing',
          });
        }
      } catch {
        // ignore corrupted existing auth.json
      }
    }

    const effectiveIncoming = applyRotatedRefreshTokenGuard(rawIncoming, mtimeMs, options);
    const meta = extractCodexAuthSafeMeta(effectiveIncoming);

    if (fs.existsSync(targetAuthPath) && areSamePath(srcAuthPath, targetAuthPath)) {
      const vaultPath = await saveCodexVaultSnapshot(effectiveIncoming, { ...options, sourceMtimeMs: mtimeMs });
      return { ok: true, email: meta.email, planTier: meta.planTier, backedUp: false, vaultPath: vaultPath || outgoingVaultPath };
    }

    if (outgoingRaw !== null) {
      await writeTextAtomicAsync(backupAuthPath, outgoingRaw, { mode: 0o600 });
      backedUp = true;
    }

    const incomingVaultPath = await saveCodexVaultSnapshot(effectiveIncoming, {
      ...options,
      sourceMtimeMs: mtimeMs,
    });

    try {
      await writeTextAtomicAsyncUnlocked(targetAuthPath, JSON.stringify(effectiveIncoming, null, 2) + '\n', { mode: 0o600 });
    } catch (err) {
      throw new Error(`Không ghi được auth.json sang ~/.codex: ${redactSecrets(err && err.message)}`);
    }

    return {
      ok: true,
      email: meta.email,
      planTier: meta.planTier,
      backedUp,
      vaultPath: incomingVaultPath || outgoingVaultPath,
    };
  });
}

function copyFileIfNewer(srcFile, destFile, copied, skipped) {
  let srcStat;
  try {
    srcStat = fs.lstatSync(srcFile);
  } catch {
    return;
  }
  if (srcStat.isSymbolicLink() || !srcStat.isFile()) return;
  const baseName = path.basename(srcFile).toLowerCase();
  if (baseName === 'auth.json' || baseName === 'auth.json.bak' || baseName.endsWith('.tmp')) {
    return;
  }
  if (fs.existsSync(destFile)) {
    try {
      const destStat = fs.lstatSync(destFile);
      if (destStat.mtimeMs >= srcStat.mtimeMs) {
        skipped.push(destFile);
        return;
      }
    } catch {
      // fall through and copy
    }
  }
  fs.mkdirSync(path.dirname(destFile), { recursive: true });
  fs.copyFileSync(srcFile, destFile);
  copied.push(destFile);
}

function copyDirRecursiveIfNewer(srcDir, destDir, copied, skipped) {
  let entries;
  try {
    entries = fs.readdirSync(srcDir, { withFileTypes: true });
  } catch {
    return;
  }
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursiveIfNewer(srcPath, destPath, copied, skipped);
    } else if (entry.isFile()) {
      copyFileIfNewer(srcPath, destPath, copied, skipped);
    }
  }
}

/**
 * Safely copy shared `AGENTS.md`, `rules/`, and `skills/` from default `~/.codex`
 * to an isolated `CODEX_HOME` directory without ever overwriting `auth.json` or newer destination files.
 */
function ensureSharedCodexAssets(
  profileDir,
  defaultCodexHome = path.join(os.homedir(), '.codex')
) {
  if (!profileDir || typeof profileDir !== 'string' || !profileDir.trim()) {
    throw new Error('Thư mục CODEX_HOME cô lập không hợp lệ');
  }
  const destRoot = path.resolve(profileDir.trim());
  const srcRoot = path.resolve(String(defaultCodexHome || path.join(os.homedir(), '.codex')));
  fs.mkdirSync(destRoot, { recursive: true });

  const copied = [];
  const skipped = [];
  if (!fs.existsSync(srcRoot) || areSamePath(srcRoot, destRoot)) {
    return { ok: true, copied, skipped };
  }

  for (const fileName of SHARED_ASSET_FILES) {
    const srcFile = path.join(srcRoot, fileName);
    if (fs.existsSync(srcFile)) {
      copyFileIfNewer(srcFile, path.join(destRoot, fileName), copied, skipped);
    }
  }

  for (const dirName of SHARED_ASSET_DIRS) {
    const srcSub = path.join(srcRoot, dirName);
    if (fs.existsSync(srcSub)) {
      try {
        if (fs.lstatSync(srcSub).isDirectory()) {
          copyDirRecursiveIfNewer(srcSub, path.join(destRoot, dirName), copied, skipped);
        }
      } catch {
        // ignore unreadable asset directory
      }
    }
  }

  return { ok: true, copied, skipped };
}

module.exports = {
  resolveCodexVaultDir,
  extractCodexAuthSafeMeta,
  readCodexAuthMeta,
  snapshotKeyForAuth,
  saveCodexVaultSnapshotSync,
  saveCodexVaultSnapshot,
  readCodexVaultSnapshot,
  switchCodexAuthFromProfile,
  switchCodexAuthAsync,
  ensureSharedCodexAssets,
};
