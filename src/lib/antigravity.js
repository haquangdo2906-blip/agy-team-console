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

/**
 * Discover a live local Antigravity daemon (`hub_*.json` / `ls_*.json`) in `~/.gemini/antigravity/daemon`.
 * Never exposes `csrfToken` through `getLsInfo()`; used internally when `env === process.env` lacks LS env vars.
 */
function discoverLiveDaemon(daemonDir = DEFAULT_DAEMON_DIR) {
  const useDefaultCache = daemonDir === DEFAULT_DAEMON_DIR;
  if (useDefaultCache && cachedDaemon) {
    if (isProcessAlive(cachedDaemon.pid) && isLoopbackLsAddress(cachedDaemon.address) && cachedDaemon.csrfToken) {
      return cachedDaemon;
    }
    cachedDaemon = null;
  }

  if (!daemonDir || typeof daemonDir !== 'string' || !fs.existsSync(daemonDir)) {
    return null;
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
    return null;
  }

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
      if (!isLoopbackLsAddress(address)) continue;

      const found = {
        address,
        csrfToken,
        pid,
        httpPort,
        file: item.name,
      };
      if (useDefaultCache) {
        cachedDaemon = found;
      }
      return found;
    } catch {
      // Ignore malformed or transient daemon files
    }
  }

  return null;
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

async function callConnectService(serviceName, method, body, env = process.env) {
  if (!method || typeof method !== 'string' || !/^[A-Za-z0-9_]+$/.test(method)) {
    throw new Error('Phương thức Antigravity LS không hợp lệ.');
  }
  const conn = resolveConnection(env);
  if (!conn) {
    throw new Error('Không có kết nối Antigravity hợp lệ (địa chỉ LS không phải loopback hoặc thiếu CSRF token).');
  }

  try {
    return await performConnectPost(serviceName, method, body, conn);
  } catch (err) {
    if (conn.fromDaemon && (!err.statusCode || err.statusCode === 401 || err.statusCode === 403)) {
      invalidateDaemonCache();
      const refreshed = resolveConnection(env);
      if (refreshed && (refreshed.address !== conn.address || refreshed.csrfToken !== conn.csrfToken)) {
        return performConnectPost(serviceName, method, body, refreshed);
      }
    }
    throw err;
  }
}

async function callLs(method, body, env = process.env) {
  return callConnectService('product.v1.ConversationService', method, body, env);
}

async function callCascadeRpc(method, body, env = process.env) {
  return callConnectService('exa.language_server_pb.LanguageServerService', method, body, env);
}

async function ping(env = process.env) {
  try {
    const r = await callLs('ListConversations', { pageSize: 1 }, env);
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

async function createConversation({ title, model, prompt }, env = process.env) {
  const info = getLsInfo(env);
  const safeModel = pickSafeAgModel(model);
  const buildBody = (m) => {
    const b = { title, model: m, tags: ['agy-team-console'], prompt: [{ text: String(prompt ?? '') }] };
    if (info.projectId) b.projectId = info.projectId;
    return b;
  };
  let r;
  try {
    r = await callLs('CreateConversation', buildBody(safeModel), env);
  } catch (err) {
    if (err && err.statusCode === 400 && safeModel !== 'pro') {
      r = await callLs('CreateConversation', buildBody('pro'), env);
    } else {
      throw err;
    }
  }
  return { id: r.conversation && r.conversation.id, conversation: r.conversation || null };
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
  // If prompt fits comfortably inside Win32 CreateProcessW arg limit, pass directly; otherwise stream via stdin.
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

async function sendToExistingConversation({ conversationId, prompt } = {}, env = process.env) {
  const cid = typeof conversationId === 'string' ? conversationId.trim() : '';
  if (!cid || !CONV_ID_RE.test(cid)) {
    throw new Error('Conversation ID không hợp lệ.');
  }
  const text = String(prompt ?? '');
  try {
    await callCascadeRpc(
      'SendUserCascadeMessage',
      {
        cascadeId: cid,
        items: [{ text }],
      },
      env
    );
    return { ok: true, mode: 'existing', via: 'cascade', conversationId: cid };
  } catch (err) {
    if (err && err.statusCode && env === process.env) {
      const conn = resolveConnection(env);
      if (conn) {
        spawnAgyConversationPrint(cid, text, conn);
        return { ok: true, mode: 'existing', via: 'cli', conversationId: cid };
      }
    }
    throw err;
  }
}

async function dispatchPromptToChat({ title, model, prompt, chatMode, conversationId } = {}, env = process.env) {
  const cid = typeof conversationId === 'string' ? conversationId.trim() : '';
  if (chatMode === 'existing' && cid) {
    await sendToExistingConversation({ conversationId: cid, prompt }, env);
    const conn = resolveConnection(env);
    return {
      ok: true,
      mode: 'existing',
      conversationId: cid,
      daemonPid: (conn && conn.daemonPid) || null,
    };
  }
  const safeModel = pickSafeAgModel(model);
  const safeTitle = typeof title === 'string' && title.trim() ? title.trim() : 'Việc mới';
  const res = await createConversation({ title: safeTitle, model: safeModel, prompt: String(prompt ?? '') }, env);
  if (!res || !res.id) {
    throw new Error('Antigravity không trả về ID cuộc trò chuyện mới.');
  }
  const conn = resolveConnection(env);
  return {
    ok: true,
    mode: 'created',
    id: res.id,
    conversationId: res.id,
    daemonPid: (conn && conn.daemonPid) || null,
  };
}

async function getRunState(conversationId, env = process.env) {
  const r = await callLs('GetConversation', { conversationId }, env);
  return {
    runState: r.state ? r.state.runState : null,
    summary: r.state ? r.state.summary : null,
    title: r.annotations ? r.annotations.title : null,
  };
}

module.exports = {
  isLoopbackLsAddress,
  discoverLiveDaemon,
  invalidateDaemonCache,
  resolveAgyCliExe,
  getLsInfo,
  callLs,
  callCascadeRpc,
  ping,
  createConversation,
  sendToExistingConversation,
  dispatchPromptToChat,
  getRunState,
};
