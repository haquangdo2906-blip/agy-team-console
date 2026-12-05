'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const DEFAULT_DAEMON_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'daemon');
const CONV_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
const SAFE_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;
const NON_AG_MODEL_RE = /^(?:byom\/|gpt-|o1|o3|o4|codex)/i;

let cachedDaemon = null;

function isLoopbackLsAddress(addr) {
  if (typeof addr !== 'string') return false;
  const trimmed = addr.trim();
  if (!trimmed || trimmed !== addr) return false;
  if (/[\s/?#@\\]/.test(addr)) return false;

  const colonIdx = addr.lastIndexOf(':');
  if (colonIdx <= 0) return false;
  const rawHost = addr.slice(0, colonIdx).toLowerCase();
  const rawPort = addr.slice(colonIdx + 1);
  if (!ALLOWED_LOOPBACK_HOSTS.has(rawHost)) return false;
  if (!/^\d{1,5}$/.test(rawPort)) return false;

  const portNum = Number(rawPort);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535 || String(portNum) !== rawPort) {
    return false;
  }

  let u;
  try {
    u = new URL(`http://${addr}`);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:') return false;
  if (!ALLOWED_LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) return false;
  if (u.username || u.password) return false;
  if (u.pathname !== '/' || u.search || u.hash) return false;

  const parsedPort = u.port ? Number(u.port) : rawPort === '80' ? 80 : NaN;
  if (!Number.isInteger(parsedPort) || parsedPort !== portNum) return false;

  return true;
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function invalidateDaemonCache() {
  cachedDaemon = null;
}

function discoverAllLiveDaemons(daemonDir = DEFAULT_DAEMON_DIR) {
  if (!daemonDir || typeof daemonDir !== 'string' || !fs.existsSync(daemonDir)) {
    return [];
  }

  let entries = [];
  try {
    entries = fs
      .readdirSync(daemonDir)
      .filter((name) => typeof name === 'string' && name.toLowerCase().endsWith('.json'))
      .map((name) => {
        const fullPath = path.join(daemonDir, name);
        try {
          const st = fs.statSync(fullPath);
          if (!st.isFile()) return null;
          const isHub = /^hub_/i.test(name) ? 1 : 0;
          return { name, fullPath, mtimeMs: st.mtimeMs || 0, isHub };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => (b.mtimeMs !== a.mtimeMs ? b.mtimeMs - a.mtimeMs : b.isHub - a.isHub));
  } catch {
    return [];
  }

  const found = [];
  const seenAddr = new Set();
  for (const item of entries) {
    try {
      const raw = fs.readFileSync(item.fullPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') continue;
      const pid = parsed.pid;
      const httpPort = Number(parsed.httpPort);
      const csrfToken = typeof parsed.csrfToken === 'string' ? parsed.csrfToken.trim() : '';
      if (!Number.isInteger(pid) || !isProcessAlive(pid)) continue;
      if (!Number.isInteger(httpPort) || httpPort < 1 || httpPort > 65535) continue;
      if (!csrfToken) continue;
      const address = `127.0.0.1:${httpPort}`;
      if (!isLoopbackLsAddress(address) || seenAddr.has(address)) continue;
      seenAddr.add(address);

      found.push({
        address,
        csrfToken,
        pid,
        httpPort,
        file: item.name,
      });
    } catch {
      // Ignore malformed or transient daemon files
    }
  }
  return found;
}

/**
 * Discover a live local Antigravity daemon (`hub_*.json` / `ls_*.json`) in `~/.gemini/antigravity/daemon`.
 */
function discoverLiveDaemon(daemonDir = DEFAULT_DAEMON_DIR) {
  const useDefaultCache = daemonDir === DEFAULT_DAEMON_DIR;
  if (useDefaultCache && cachedDaemon) {
    if (isProcessAlive(cachedDaemon.pid) && isLoopbackLsAddress(cachedDaemon.address) && cachedDaemon.csrfToken) {
      return cachedDaemon;
    }
    cachedDaemon = null;
  }

  const all = discoverAllLiveDaemons(daemonDir);
  if (!all.length) return null;
  if (useDefaultCache) {
    cachedDaemon = all[0];
  }
  return all[0];
}

function resolveConnection(env = process.env) {
  const validAddr = Boolean(env && isLoopbackLsAddress(env.ANTIGRAVITY_LS_ADDRESS));
  const rawToken = env && typeof env.ANTIGRAVITY_CSRF_TOKEN === 'string' ? env.ANTIGRAVITY_CSRF_TOKEN.trim() : '';
  const envPid = env && env.ANTIGRAVITY_DAEMON_PID ? Number(env.ANTIGRAVITY_DAEMON_PID) : NaN;
  if (validAddr && rawToken) {
    return {
      address: env.ANTIGRAVITY_LS_ADDRESS,
      csrfToken: rawToken,
      projectId: (env && env.ANTIGRAVITY_PROJECT_ID) || null,
      daemonPid: Number.isInteger(envPid) && envPid > 0 ? envPid : null,
      fromDaemon: false,
    };
  }

  // Only probe ~/.gemini/antigravity/daemon when using the real process.env so unit tests passing `{}` stay isolated.
  if (env === process.env) {
    const daemon = discoverLiveDaemon();
    if (daemon && isLoopbackLsAddress(daemon.address) && daemon.csrfToken) {
      return {
        address: daemon.address,
        csrfToken: daemon.csrfToken,
        projectId: (env && env.ANTIGRAVITY_PROJECT_ID) || null,
        daemonPid: Number.isInteger(daemon.pid) && daemon.pid > 0 ? daemon.pid : null,
        fromDaemon: true,
      };
    }
  }

  return null;
}

function getLsInfo(env = process.env) {
  const conn = resolveConnection(env);
  return {
    available: Boolean(conn),
    projectId: (env && env.ANTIGRAVITY_PROJECT_ID) || null,
  };
}

async function performConnectPost(serviceName, method, body, conn) {
  if (!conn || !isLoopbackLsAddress(conn.address) || !conn.csrfToken) {
    throw new Error('Không có kết nối Antigravity hợp lệ (địa chỉ LS không phải loopback hoặc thiếu CSRF token).');
  }
  const targetUrl = new URL(`/${serviceName}/${method}`, `http://${conn.address}`).toString();
  const res = await fetch(targetUrl, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': conn.csrfToken,
    },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
    err.statusCode = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : {};
}

function listCandidateConnections(env = process.env, daemonDir = null) {
  const candidates = [];
  const seenAddr = new Set();
  const validAddr = Boolean(env && isLoopbackLsAddress(env.ANTIGRAVITY_LS_ADDRESS));
  const rawToken = env && typeof env.ANTIGRAVITY_CSRF_TOKEN === 'string' ? env.ANTIGRAVITY_CSRF_TOKEN.trim() : '';
  const envPid = env && env.ANTIGRAVITY_DAEMON_PID ? Number(env.ANTIGRAVITY_DAEMON_PID) : NaN;
  if (validAddr && rawToken) {
    seenAddr.add(env.ANTIGRAVITY_LS_ADDRESS);
    candidates.push({
      address: env.ANTIGRAVITY_LS_ADDRESS,
      csrfToken: rawToken,
      projectId: (env && env.ANTIGRAVITY_PROJECT_ID) || null,
      daemonPid: Number.isInteger(envPid) && envPid > 0 ? envPid : null,
      fromDaemon: false,
    });
  }

  const probeDir =
    typeof daemonDir === 'string' && daemonDir.trim()
      ? daemonDir.trim()
      : env === process.env
      ? DEFAULT_DAEMON_DIR
      : null;

  if (probeDir) {
    for (const daemon of discoverAllLiveDaemons(probeDir)) {
      if (!daemon || !isLoopbackLsAddress(daemon.address) || !daemon.csrfToken) continue;
      if (seenAddr.has(daemon.address)) continue;
      seenAddr.add(daemon.address);
      candidates.push({
        address: daemon.address,
        csrfToken: daemon.csrfToken,
        projectId: (env && env.ANTIGRAVITY_PROJECT_ID) || null,
        daemonPid: Number.isInteger(daemon.pid) && daemon.pid > 0 ? daemon.pid : null,
        fromDaemon: true,
        file: daemon.file,
      });
    }
  }

  return candidates;
}

function extractPlanTier(userStatus) {
  if (!userStatus || typeof userStatus !== 'object') return null;
  const raw =
    (userStatus.planStatus && userStatus.planStatus.planInfo && (userStatus.planStatus.planInfo.teamsTier || userStatus.planStatus.planInfo.planName)) ||
    (userStatus.userTier && (userStatus.userTier.name || userStatus.userTier.id)) ||
    userStatus.planTier ||
    null;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

async function probeDaemonUserStatus(conn) {
  if (!conn || !isLoopbackLsAddress(conn.address) || !conn.csrfToken) {
    return { ok: false, email: null, planTier: null, cascadeModelConfigData: null };
  }
  try {
    const res = await performConnectPost('exa.language_server_pb.LanguageServerService', 'GetUserStatus', {}, conn);
    const userStatus = res && res.userStatus && typeof res.userStatus === 'object' ? res.userStatus : null;
    const email =
      userStatus && typeof userStatus.email === 'string' && userStatus.email.trim()
        ? userStatus.email.trim().toLowerCase()
        : null;
    const planTier = extractPlanTier(userStatus);
    const cascadeModelConfigData =
      (userStatus && userStatus.cascadeModelConfigData) || (res && res.cascadeModelConfigData) || null;
    return {
      ok: true,
      email,
      planTier,
      cascadeModelConfigData,
    };
  } catch (err) {
    return {
      ok: false,
      email: null,
      planTier: null,
      cascadeModelConfigData: null,
      statusCode: err && err.statusCode,
    };
  }
}

async function probeConnectionEmail(conn) {
  const st = await probeDaemonUserStatus(conn);
  return {
    ok: st.ok,
    email: st.email,
    ...(st.statusCode !== undefined ? { statusCode: st.statusCode } : {}),
  };
}

async function listActiveDaemonsWithIdentity(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const env = safeOpts.env !== undefined ? safeOpts.env : process.env;
  const daemonDir = typeof safeOpts.daemonDir === 'string' && safeOpts.daemonDir.trim() ? safeOpts.daemonDir.trim() : null;
  const candidates = listCandidateConnections(env, daemonDir);
  if (!candidates.length) return [];

  const results = await Promise.all(
    candidates.map(async (conn) => {
      const identity = await probeDaemonUserStatus(conn);
      return {
        ...conn,
        conn,
        ok: identity.ok,
        email: identity.email,
        planTier: identity.planTier,
        cascadeModelConfigData: identity.cascadeModelConfigData,
      };
    })
  );
  return results;
}

async function findDaemonByEmail(email, opts = {}) {
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!cleanEmail) return null;
  const active = await listActiveDaemonsWithIdentity(opts);
  return active.find((item) => item.ok && item.email === cleanEmail) || null;
}

async function waitForDaemonByEmail(email, opts = {}) {
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!cleanEmail) return null;
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const timeoutMs = Number.isFinite(safeOpts.timeoutMs) && safeOpts.timeoutMs >= 0 ? Number(safeOpts.timeoutMs) : 20000;
  const pollMs = Number.isFinite(safeOpts.pollMs) && safeOpts.pollMs > 0 ? Number(safeOpts.pollMs) : 500;
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const found = await findDaemonByEmail(cleanEmail, {
      daemonDir: safeOpts.daemonDir,
      env: safeOpts.env,
    });
    if (found) return found;
    if (Date.now() >= deadline) break;
    const waitMs = Math.min(pollMs, Math.max(1, deadline - Date.now()));
    await new Promise((r) => setTimeout(r, waitMs));
  }
  return null;
}

async function resolveVerifiedConnection(env = process.env, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const expectedEmail =
    typeof safeOpts.expectedEmail === 'string' && safeOpts.expectedEmail.trim()
      ? safeOpts.expectedEmail.trim().toLowerCase()
      : null;
  const requireAccountMatch = Boolean(safeOpts.requireAccountMatch);
  const daemonDir = typeof safeOpts.daemonDir === 'string' && safeOpts.daemonDir.trim() ? safeOpts.daemonDir.trim() : null;

  const candidates = listCandidateConnections(env, daemonDir);
  if (!candidates.length) {
    throw new Error('Không có kết nối Antigravity hợp lệ (địa chỉ LS không phải loopback hoặc thiếu CSRF token).');
  }

  if (!expectedEmail) {
    return candidates[0];
  }

  const probed = [];
  for (const cand of candidates) {
    const info = await probeConnectionEmail(cand);
    probed.push({ cand, info });
    if (info.ok && info.email === expectedEmail) {
      return cand;
    }
  }

  const observedEmails = probed.map((p) => p.info.email).filter(Boolean);
  if (observedEmails.length > 0) {
    const err = new Error(
      `Endpoint Antigravity đang chạy tài khoản ${observedEmails.join(', ')}, không khớp tài khoản đích ${expectedEmail}; đã dừng để tránh gửi nhầm.`
    );
    err.code = 'AG_ACCOUNT_MISMATCH';
    throw err;
  }

  if (requireAccountMatch) {
    const err = new Error(
      `Không xác minh được endpoint Antigravity thuộc tài khoản ${expectedEmail}; đã dừng để tránh gửi nhầm phiên cũ.`
    );
    err.code = 'AG_ACCOUNT_UNVERIFIED';
    throw err;
  }

  return candidates[0];
}

async function callConnectServiceWithMeta(serviceName, method, body, env = process.env, connOverride = null) {
  if (!method || typeof method !== 'string' || !/^[A-Za-z0-9_]+$/.test(method)) {
    throw new Error('Phương thức Antigravity LS không hợp lệ.');
  }
  const conn = connOverride || resolveConnection(env);
  if (!conn) {
    throw new Error('Không có kết nối Antigravity hợp lệ (địa chỉ LS không phải loopback hoặc thiếu CSRF token).');
  }

  try {
    const data = await performConnectPost(serviceName, method, body, conn);
    return { data, conn };
  } catch (err) {
    if (!connOverride && conn.fromDaemon && (!err.statusCode || err.statusCode === 401 || err.statusCode === 403)) {
      invalidateDaemonCache();
      const refreshed = resolveConnection(env);
      if (refreshed && (refreshed.address !== conn.address || refreshed.csrfToken !== conn.csrfToken)) {
        const data = await performConnectPost(serviceName, method, body, refreshed);
        return { data, conn: refreshed };
      }
    }
    throw err;
  }
}

async function callConnectService(serviceName, method, body, env = process.env, connOverride = null) {
  const res = await callConnectServiceWithMeta(serviceName, method, body, env, connOverride);
  return res.data;
}

async function callLs(method, body, env = process.env, connOverride = null) {
  return callConnectService('product.v1.ConversationService', method, body, env, connOverride);
}

async function callCascadeRpc(method, body, env = process.env, connOverride = null) {
  return callConnectService('exa.language_server_pb.LanguageServerService', method, body, env, connOverride);
}

async function ping(env = process.env, connOverride = null) {
  try {
    const r = await callLs('ListConversations', { pageSize: 1 }, env, connOverride);
    return { ok: true, count: Array.isArray(r.conversations) ? r.conversations.length : 0 };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function pickSafeAgModel(model) {
  const raw = typeof model === 'string' ? model.trim() : '';
  if (!raw || NON_AG_MODEL_RE.test(raw) || !SAFE_MODEL_RE.test(raw)) {
    return 'gemini-4-hydrogen-high';
  }
  return raw;
}

async function createConversation({ title, model, prompt }, env = process.env, connOverride = null) {
  const info = getLsInfo(env);
  const safeModel = pickSafeAgModel(model);
  const projectId = (connOverride && connOverride.projectId) || info.projectId || null;
  const buildBody = (m) => {
    const b = { title, model: m, tags: ['agy-team-console'], prompt: [{ text: String(prompt ?? '') }] };
    if (projectId) b.projectId = projectId;
    return b;
  };
  let result;
  try {
    result = await callConnectServiceWithMeta(
      'product.v1.ConversationService',
      'CreateConversation',
      buildBody(safeModel),
      env,
      connOverride
    );
  } catch (err) {
    if (err && err.statusCode === 400 && safeModel !== 'pro') {
      result = await callConnectServiceWithMeta(
        'product.v1.ConversationService',
        'CreateConversation',
        buildBody('pro'),
        env,
        connOverride
      );
    } else {
      throw err;
    }
  }
  const r = result.data || {};
  return {
    id: r.conversation && r.conversation.id,
    conversation: r.conversation || null,
    daemonPid: (result.conn && result.conn.daemonPid) || null,
  };
}

function resolveAgyCliExe(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const localAppData =
    safeOpts.localAppData !== undefined
      ? safeOpts.localAppData
      : process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const pathEnv = safeOpts.pathEnv !== undefined ? safeOpts.pathEnv : process.env.PATH;
  const candidates = localAppData
    ? [
        path.join(localAppData, 'agy', 'bin', 'agy.exe'),
        path.join(localAppData, 'Programs', 'antigravity', 'bin', 'agy.exe'),
        path.join(localAppData, 'Programs', 'Antigravity IDE', 'bin', 'agy.exe'),
      ]
    : [];
  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {
      // ignore
    }
  }
  const pathDirs = String(pathEnv || '')
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"+|"+$/g, '').trim())
    .filter(Boolean);
  for (const dir of pathDirs) {
    const full = path.join(dir, 'agy.exe');
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    } catch {
      // ignore
    }
  }
  return null;
}

function buildCleanAgyPrintEnv(conn) {
  const childEnv = { ...process.env };
  for (const key of Object.keys(childEnv)) {
    const upper = key.toUpperCase();
    if (
      upper === 'ELECTRON_RUN_AS_NODE' ||
      upper === 'ELECTRON_NO_ATTACH_CONSOLE' ||
      upper === 'ELECTRON_NO_ASAR' ||
      upper === 'NODE_OPTIONS' ||
      upper === 'CHROME_CRASHPAD_PIPE_NAME' ||
      upper === 'ANTIGRAVITY_CONVERSATION_ID' ||
      upper.startsWith('VSCODE_IPC_HOOK')
    ) {
      delete childEnv[key];
    } else if (
      (upper === 'CLOUD_CODE_URL' || upper === 'GOOGLE_GEMINI_BASE_URL' || upper === 'AICODE_ENDPOINT_URL') &&
      typeof childEnv[key] === 'string' &&
      childEnv[key].includes('127.0.0.1:24180')
    ) {
      delete childEnv[key];
    } else if (upper === 'GEMINI_API_KEY' && childEnv[key] === 'agy-byom-local') {
      delete childEnv[key];
    }
  }
  if (conn && isLoopbackLsAddress(conn.address) && conn.csrfToken) {
    childEnv.ANTIGRAVITY_LS_ADDRESS = conn.address;
    childEnv.ANTIGRAVITY_CSRF_TOKEN = conn.csrfToken;
  }
  return childEnv;
}

function spawnAgyConversationPrint(conversationId, promptText, conn) {
  const agyExe = resolveAgyCliExe();
  if (!agyExe) {
    throw new Error('Không tìm thấy agy.exe để đẩy tin nhắn vào phiên chat hiện có.');
  }
  const safePrompt = promptText.startsWith('-') ? ` ${promptText}` : promptText;
  const childEnv = buildCleanAgyPrintEnv(conn);
  const safeCwd = fs.existsSync(os.homedir()) ? os.homedir() : undefined;
  if (safePrompt.length <= 20000) {
    const child = spawn(agyExe, ['--conversation', conversationId, '--print', safePrompt], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      cwd: safeCwd,
      env: childEnv,
    });
    child.on('error', () => {});
    child.unref();
    return;
  }
  const child = spawn(agyExe, ['--conversation', conversationId, '--print'], {
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore'],
    windowsHide: true,
    cwd: safeCwd,
    env: childEnv,
  });
  child.on('error', () => {});
  if (child.stdin) {
    child.stdin.on('error', () => {});
    child.stdin.end(promptText, 'utf8');
  }
  child.unref();
}

async function sendToExistingConversation({ conversationId, prompt } = {}, env = process.env, connOverride = null) {
  const cid = typeof conversationId === 'string' ? conversationId.trim() : '';
  if (!cid || !CONV_ID_RE.test(cid)) {
    throw new Error('Conversation ID không hợp lệ.');
  }
  const text = String(prompt ?? '');
  try {
    const res = await callConnectServiceWithMeta(
      'exa.language_server_pb.LanguageServerService',
      'SendUserCascadeMessage',
      {
        cascadeId: cid,
        items: [{ text }],
      },
      env,
      connOverride
    );
    return {
      ok: true,
      mode: 'existing',
      via: 'cascade',
      conversationId: cid,
      daemonPid: (res.conn && res.conn.daemonPid) || null,
    };
  } catch (err) {
    if (err && err.statusCode && (env === process.env || connOverride)) {
      const conn = connOverride || resolveConnection(env);
      if (conn && resolveAgyCliExe()) {
        spawnAgyConversationPrint(cid, text, conn);
        return {
          ok: true,
          mode: 'existing',
          via: 'cli',
          conversationId: cid,
          daemonPid: conn.daemonPid || null,
        };
      }
    }
    throw err;
  }
}

async function dispatchToDaemon(connOrEntry, { title, model, prompt, chatMode, conversationId } = {}, env = process.env) {
  const conn = connOrEntry && connOrEntry.conn ? connOrEntry.conn : connOrEntry;
  if (!conn || !isLoopbackLsAddress(conn.address) || !conn.csrfToken) {
    throw new Error('Không có kết nối Antigravity daemon hợp lệ.');
  }

  const cid = typeof conversationId === 'string' ? conversationId.trim() : '';
  if (chatMode === 'existing' && cid) {
    const sendRes = await sendToExistingConversation({ conversationId: cid, prompt }, env, conn);
    return {
      ok: true,
      mode: 'existing',
      via: sendRes.via || 'cascade',
      conversationId: cid,
      daemonPid: sendRes.daemonPid || conn.daemonPid || null,
    };
  }

  const safeModel = pickSafeAgModel(model);
  const safeTitle = typeof title === 'string' && title.trim() ? title.trim() : 'Việc mới';
  const res = await createConversation(
    { title: safeTitle, model: safeModel, prompt: String(prompt ?? '') },
    env,
    conn
  );
  if (!res || !res.id) {
    throw new Error('Antigravity không trả về ID cuộc trò chuyện mới.');
  }
  return {
    ok: true,
    mode: 'created',
    id: res.id,
    conversationId: res.id,
    daemonPid: res.daemonPid || conn.daemonPid || null,
  };
}

async function dispatchPromptToChat(
  { title, model, prompt, chatMode, conversationId, expectedEmail, requireAccountMatch, daemonDir } = {},
  env = process.env
) {
  const cid = typeof conversationId === 'string' ? conversationId.trim() : '';
  const needsVerifiedConn = Boolean(
    (typeof expectedEmail === 'string' && expectedEmail.trim()) || requireAccountMatch || daemonDir
  );
  const conn = needsVerifiedConn
    ? await resolveVerifiedConnection(env, { expectedEmail, requireAccountMatch, daemonDir })
    : resolveConnection(env);

  if (!conn) {
    throw new Error('Không có kết nối Antigravity hợp lệ (địa chỉ LS không phải loopback hoặc thiếu CSRF token).');
  }

  return dispatchToDaemon(conn, { title, model, prompt, chatMode, conversationId: cid }, env);
}

async function getRunState(conversationId, env = process.env, connOverride = null) {
  const r = await callLs('GetConversation', { conversationId }, env, connOverride);
  return {
    runState: r.state ? r.state.runState : null,
    summary: r.state ? r.state.summary : null,
    updateTime: (r.state && (r.state.updateTime || r.state.updatedAt)) || r.updateTime || null,
    title: r.annotations ? r.annotations.title : null,
  };
}

module.exports = {
  DEFAULT_DAEMON_DIR,
  isLoopbackLsAddress,
  isProcessAlive,
  discoverAllLiveDaemons,
  discoverLiveDaemon,
  resolveConnection,
  listCandidateConnections,
  probeDaemonUserStatus,
  probeConnectionEmail,
  listActiveDaemonsWithIdentity,
  findDaemonByEmail,
  waitForDaemonByEmail,
  resolveVerifiedConnection,
  invalidateDaemonCache,
  resolveAgyCliExe,
  getLsInfo,
  callLs,
  callCascadeRpc,
  ping,
  createConversation,
  sendToExistingConversation,
  dispatchToDaemon,
  dispatchPromptToChat,
  getRunState,
};
