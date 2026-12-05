'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_WS_TIMEOUT_MS = 3500;
const DEFAULT_STARTUP_WAIT_MS = 4000;
const MAX_RENAME_ATTEMPTS = 6;
const ACCOUNT_ID_RE = /^[A-Za-z0-9._:@-]{1,128}$/;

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
  'secret',
  'password',
  'token',
  'tokens',
]);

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

function redactText(text) {
  if (text == null) return '';
  let out = String(text);
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1••••');
  out = out.replace(/((?:auth[_-]?token|access[_-]?token|refresh[_-]?token|oauth[_-]?token|api[_-]?key|secret|password)\s*["':=]+\s*)[^\s"',}]+/gi, '$1••••');
  out = out.replace(/sk-(?:proj-)?[A-Za-z0-9_-]{12,}/g, '••••');
  out = out.replace(/AIza[0-9A-Za-z_-]{16,}/g, '••••');
  return out;
}

function sanitizeEmail(raw) {
  if (raw == null) return null;
  const cleaned = String(raw).trim().replace(/[\r\n\t<>'"`\\]/g, '');
  return cleaned ? cleaned : null;
}

function stripSensitiveFields(value) {
  if (value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(stripSensitiveFields);
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEYS.has(String(k).toLowerCase())) continue;
    out[k] = stripSensitiveFields(v);
  }
  return out;
}

function resolveCockpitDir(options = {}) {
  if (options && Object.prototype.hasOwnProperty.call(options, 'cockpitDir') && options.cockpitDir !== undefined) {
    return options.cockpitDir;
  }
  if (process.env.AGY_COCKPIT_DIR !== undefined) {
    return process.env.AGY_COCKPIT_DIR;
  }
  return path.join(os.homedir(), '.cockpit_tools');
}

function isPidAlive(pid, checkPidFn = null) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (typeof checkPidFn === 'function') {
    try {
      return Boolean(checkPidFn(pid));
    } catch {
      return false;
    }
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function collectCandidateExesInDir(dirPath, out) {
  if (!dirPath || !fs.existsSync(dirPath)) return;
  const exeNames = ['cockpit-tools.exe', 'Cockpit Tools.exe'];
  for (const exeName of exeNames) {
    const direct = path.join(dirPath, exeName);
    try {
      const st = fs.statSync(direct);
      if (st.isFile()) out.push({ exe: direct, mtimeMs: st.mtimeMs });
    } catch {
      // ignore missing
    }
  }
  try {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (entry.isFile() && /^cockpit[- ]?tools\.exe$/i.test(entry.name)) {
        const full = path.join(dirPath, entry.name);
        try {
          out.push({ exe: full, mtimeMs: fs.statSync(full).mtimeMs });
        } catch {
          // ignore
        }
      } else if (entry.isDirectory()) {
        const subDir = path.join(dirPath, entry.name);
        for (const exeName of exeNames) {
          const nested = path.join(subDir, exeName);
          try {
            const st = fs.statSync(nested);
            if (st.isFile()) out.push({ exe: nested, mtimeMs: st.mtimeMs });
          } catch {
            // ignore
          }
        }
      }
    }
  } catch {
    // ignore unreadable directory
  }
}

/**
 * Discover `cockpit-tools.exe` / `Cockpit Tools.exe` across standard Windows install locations
 * AND MSIX Sandboxed LocalCache (`%LOCALAPPDATA%\Packages\OpenAI.Codex_*\LocalCache\Local\Cockpit Tools\*`).
 */
function resolveCockpitToolsExe(options = {}) {
  const explicit = (options && options.cockpitExe) || process.env.COCKPIT_TOOLS_EXE || '';
  if (explicit && typeof explicit === 'string' && fs.existsSync(explicit)) {
    try {
      if (fs.statSync(explicit).isFile()) return explicit;
    } catch {
      // fall through
    }
  }

  const home = (options && options.homeDir) || os.homedir();
  const localAppData = (options && options.localAppData) || process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const programFiles = (options && options.programFiles) || process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = (options && options.programFilesX86) || process.env['ProgramFiles(x86)'] || '';

  const candidateDirs = [
    path.join(localAppData, 'Cockpit Tools'),
    path.join(localAppData, 'cockpit-tools'),
    path.join(localAppData, 'Programs', 'Cockpit Tools'),
    path.join(localAppData, 'Programs', 'cockpit-tools'),
    path.join(programFiles, 'Cockpit Tools'),
  ];
  if (programFiles !== 'C:\\Program Files') {
    candidateDirs.push('C:\\Program Files\\Cockpit Tools');
  }
  if (programFilesX86) {
    candidateDirs.push(path.join(programFilesX86, 'Cockpit Tools'));
  }

  const packagesRoot = path.join(localAppData, 'Packages');
  if (fs.existsSync(packagesRoot)) {
    try {
      for (const pkg of fs.readdirSync(packagesRoot, { withFileTypes: true })) {
        if (!pkg.isDirectory() || !/^OpenAI\.Codex_/i.test(pkg.name)) continue;
        const localCacheLocal = path.join(packagesRoot, pkg.name, 'LocalCache', 'Local');
        candidateDirs.push(path.join(localCacheLocal, 'Cockpit Tools'));
        candidateDirs.push(path.join(localCacheLocal, 'cockpit-tools'));
        candidateDirs.push(path.join(localCacheLocal, 'Programs', 'Cockpit Tools'));
        candidateDirs.push(path.join(localCacheLocal, 'Programs', 'cockpit-tools'));
      }
    } catch {
      // ignore unreadable Packages directory
    }
  }

  const found = [];
  const seen = new Set();
  for (const dir of candidateDirs) {
    const batch = [];
    collectCandidateExesInDir(dir, batch);
    for (const item of batch) {
      const normKey = process.platform === 'win32' ? path.resolve(item.exe).toLowerCase() : path.resolve(item.exe);
      if (seen.has(normKey)) continue;
      seen.add(normKey);
      found.push(item);
    }
  }

  if (!found.length) return null;
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found[0].exe;
}

/**
 * Private reader that includes `authToken` strictly in memory for WebSocket loopback auth.
 * NEVER export this function or return its `authToken` field to callers.
 */
function readServerConfigInternal(cockpitDir = resolveCockpitDir(), options = {}) {
  if (!cockpitDir || typeof cockpitDir !== 'string') {
    return { ok: false, running: false, wsPort: null, pid: null, version: null, startedAt: null, authToken: null };
  }
  const serverJsonPath = path.join(cockpitDir, 'server.json');
  if (!fs.existsSync(serverJsonPath)) {
    return { ok: false, running: false, wsPort: null, pid: null, version: null, startedAt: null, authToken: null };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(serverJsonPath, 'utf8'));
    if (!raw || typeof raw !== 'object') {
      return { ok: false, running: false, wsPort: null, pid: null, version: null, startedAt: null, authToken: null };
    }
    const wsPort = Number(raw.ws_port);
    const pid = Number(raw.pid);
    const authToken = typeof raw.auth_token === 'string' ? raw.auth_token.trim() : '';
    const version = raw.version != null && String(raw.version).trim() ? String(raw.version).trim() : null;
    const startedAt = raw.started_at ?? null;

    const validPort = Number.isInteger(wsPort) && wsPort >= 1 && wsPort <= 65535;
    const alive = isPidAlive(pid, options && options.checkPidAlive);
    const ok = Boolean(validPort && alive && authToken.length > 0);
    return {
      ok,
      running: alive && validPort,
      wsPort: validPort ? wsPort : null,
      pid: Number.isInteger(pid) && pid > 0 ? pid : null,
      version,
      startedAt,
      authToken: ok ? authToken : null,
    };
  } catch {
    return { ok: false, running: false, wsPort: null, pid: null, version: null, startedAt: null, authToken: null };
  }
}

/**
 * Public server config reader (`~/.cockpit_tools/server.json`).
 * Strictly omits `auth_token` so secrets never leave this module.
 */
function readServerConfig(cockpitDir = resolveCockpitDir(), options = {}) {
  const internal = readServerConfigInternal(cockpitDir, options);
  return {
    ok: internal.ok,
    running: internal.running,
    wsPort: internal.wsPort,
    pid: internal.pid,
    version: internal.version,
    startedAt: internal.startedAt,
  };
}

function encodeWsFrame(opcode, payloadBuf) {
  const mask = crypto.randomBytes(4);
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payloadBuf[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, mask, masked]);
}

function sendWsText(socket, text) {
  if (!socket || socket.destroyed) return;
  socket.write(encodeWsFrame(0x01, Buffer.from(String(text), 'utf8')));
}

function closeWsCleanly(socket) {
  if (!socket || socket.destroyed) return;
  try {
    socket.write(encodeWsFrame(0x08, Buffer.alloc(0)));
    socket.end();
  } catch {
    // ignore
  }
  setTimeout(() => {
    if (!socket.destroyed) {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
    }
  }, 50).unref();
}

/**
 * Connect to Cockpit Tools loopback WebSocket (`ws://127.0.0.1:${ws_port}`),
 * perform the standard `hello` handshake, dispatch `{ type, payload }`, and resolve
 * the matching response cleanly within 3.5s.
 */
function callCockpitWs(type, payload = {}, options = {}) {
  const cleanType = typeof type === 'string' ? type.trim() : '';
  if (!cleanType) {
    return Promise.reject(new Error('Loại yêu cầu Cockpit WebSocket không hợp lệ'));
  }

  const cockpitDir = resolveCockpitDir(options);
  const srv = readServerConfigInternal(cockpitDir, options);
  if (!srv.ok || !srv.wsPort || !srv.authToken) {
    return Promise.reject(new Error('Cockpit Tools hiện không chạy hoặc chưa sẵn sàng kết nối WebSocket'));
  }

  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_WS_TIMEOUT_MS;

  const safePayload = payload && typeof payload === 'object' ? { ...payload } : {};
  const requestId =
    typeof safePayload.request_id === 'string' && safePayload.request_id.trim()
      ? safePayload.request_id.trim()
      : crypto.randomUUID();

  return new Promise((resolve, reject) => {
    let settled = false;
    let activeSocket = null;
    let req = null;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activeSocket) {
        closeWsCleanly(activeSocket);
      } else if (req) {
        try {
          req.destroy();
        } catch {
          // ignore
        }
      }
      if (err) reject(err);
      else resolve(result);
    };

    const timer = setTimeout(() => {
      finish(new Error(`Quá thời gian chờ phản hồi từ Cockpit Tools (${cleanType})`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    const wsKey = crypto.randomBytes(16).toString('base64');
    const expectedAccept = crypto.createHash('sha1').update(wsKey + WS_GUID).digest('base64');

    req = http.request({
      host: '127.0.0.1',
      port: srv.wsPort,
      path: '/',
      method: 'GET',
      headers: {
        Host: `127.0.0.1:${srv.wsPort}`,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': wsKey,
        Authorization: `Bearer ${srv.authToken}`,
      },
    });

    req.on('response', (res) => {
      res.resume();
      finish(new Error(`Cockpit Tools từ chối kết nối WebSocket (HTTP ${res.statusCode || 0})`));
    });

    req.on('error', (err) => {
      finish(new Error(`Không kết nối được Cockpit Tools WebSocket: ${redactText(err && err.message)}`));
    });

    req.on('upgrade', (res, socket, head) => {
      activeSocket = socket;
      const acceptHeader = String(res.headers['sec-websocket-accept'] || '').trim();
      if (res.statusCode !== 101 || (acceptHeader && acceptHeader !== expectedAccept)) {
        return finish(new Error('Bắt tay WebSocket với Cockpit Tools không hợp lệ'));
      }

      let recvBuf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
      let fragBuffers = [];

      const handleParsedMessage = (msg) => {
        if (!msg || typeof msg !== 'object') return;
        const msgType = typeof msg.type === 'string' ? msg.type : '';
        const msgPayload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
        const msgReqId = typeof msgPayload.request_id === 'string' ? msgPayload.request_id : null;

        if (msgType === 'response.error' || msgType === 'error') {
          if (!msgReqId || msgReqId === requestId) {
            const errMsg = redactText(msgPayload.message || msgPayload.error || 'Cockpit Tools trả về lỗi');
            return finish(new Error(errMsg));
          }
          return;
        }

        if (cleanType === 'request.switch_account') {
          if (msgType === 'event.switch_error') {
            if (!msgReqId || msgReqId === requestId) {
              const errMsg = redactText(msgPayload.message || msgPayload.error || 'Chuyển tài khoản qua Cockpit Tools thất bại');
              return finish(new Error(errMsg));
            }
          }
          if (msgType === 'event.account_switched') {
            const targetId = safePayload.account_id ? String(safePayload.account_id) : null;
            const switchedId = msgPayload.account_id || msgPayload.current_account_id || msgPayload.id || null;
            if (!targetId || !switchedId || String(switchedId) === targetId) {
              return finish(null, { type: msgType, payload: stripSensitiveFields(msgPayload) });
            }
          }
        }

        if (msgType.startsWith('response.')) {
          const matchesId = msgReqId === requestId || (!msgReqId && cleanType === 'request.get_accounts' && msgType === 'response.accounts');
          if (!matchesId) return;
          if (msgPayload.ok === false || (typeof msgPayload.error === 'string' && msgPayload.error.trim())) {
            const errMsg = redactText(msgPayload.error || msgPayload.message || 'Yêu cầu Cockpit Tools thất bại');
            return finish(new Error(errMsg));
          }
          return finish(null, { type: msgType, payload: stripSensitiveFields(msgPayload) });
        }
      };

      const drainFrames = () => {
        while (recvBuf.length >= 2 && !settled) {
          const b0 = recvBuf[0];
          const b1 = recvBuf[1];
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const isMasked = (b1 & 0x80) !== 0;
          let payloadLen = b1 & 0x7f;
          let offset = 2;

          if (payloadLen === 126) {
            if (recvBuf.length < 4) return;
            payloadLen = recvBuf.readUInt16BE(2);
            offset = 4;
          } else if (payloadLen === 127) {
            if (recvBuf.length < 10) return;
            const bigLen = recvBuf.readBigUInt64BE(2);
            if (bigLen > BigInt(16 * 1024 * 1024)) {
              return finish(new Error('Khung dữ liệu Cockpit WebSocket vượt quá giới hạn an toàn'));
            }
            payloadLen = Number(bigLen);
            offset = 10;
          }

          let maskKey = null;
          if (isMasked) {
            if (recvBuf.length < offset + 4) return;
            maskKey = recvBuf.subarray(offset, offset + 4);
            offset += 4;
          }

          if (recvBuf.length < offset + payloadLen) return;
          let frameData = recvBuf.subarray(offset, offset + payloadLen);
          recvBuf = recvBuf.subarray(offset + payloadLen);

          if (isMasked && maskKey) {
            const unmasked = Buffer.from(frameData);
            for (let i = 0; i < unmasked.length; i++) {
              unmasked[i] ^= maskKey[i & 3];
            }
            frameData = unmasked;
          }

          if (opcode === 0x09) {
            // Ping -> reply Pong
            if (!socket.destroyed) socket.write(encodeWsFrame(0x0a, frameData));
            continue;
          }
          if (opcode === 0x0a) {
            // Pong
            continue;
          }
          if (opcode === 0x08) {
            return finish(new Error('Cockpit Tools đóng kết nối WebSocket trước khi phản hồi'));
          }
          if (opcode === 0x01 || opcode === 0x00) {
            fragBuffers.push(frameData);
            if (fin) {
              const fullBuf = fragBuffers.length === 1 ? fragBuffers[0] : Buffer.concat(fragBuffers);
              fragBuffers = [];
              let parsed = null;
              try {
                parsed = JSON.parse(fullBuf.toString('utf8'));
              } catch {
                parsed = null;
              }
              if (parsed) handleParsedMessage(parsed);
            }
          }
        }
      };

      socket.on('data', (chunk) => {
        recvBuf = recvBuf.length ? Buffer.concat([recvBuf, chunk]) : chunk;
        drainFrames();
      });

      socket.on('error', (err) => {
        finish(new Error(`Lỗi kết nối Cockpit WebSocket: ${redactText(err && err.message)}`));
      });

      socket.on('close', () => {
        if (!settled) {
          finish(new Error('Kết nối Cockpit WebSocket đã đóng trước khi hoàn tất'));
        }
      });

      sendWsText(
        socket,
        JSON.stringify({
          type: 'hello',
          payload: {
            client: 'vscode-extension',
            protocol: 1,
            auth_token: srv.authToken,
          },
        })
      );

      sendWsText(
        socket,
        JSON.stringify({
          type: cleanType,
          payload: {
            ...safePayload,
            request_id: requestId,
            auth_token: srv.authToken,
          },
        })
      );

      if (recvBuf.length > 0) {
        drainFrames();
      }
    });

    req.end();
  });
}

function readCurrentAccountJsonMeta(cockpitDir) {
  if (!cockpitDir || typeof cockpitDir !== 'string') {
    return { accountId: null, email: null };
  }
  const curPath = path.join(cockpitDir, 'current_account.json');
  if (!fs.existsSync(curPath)) {
    return { accountId: null, email: null };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(curPath, 'utf8'));
    if (!raw || typeof raw !== 'object') {
      return { accountId: null, email: null };
    }
    const rawId = raw.current_account_id ?? raw.account_id ?? raw.current_id ?? raw.id ?? null;
    const accountId = rawId != null && String(rawId).trim() ? String(rawId).trim() : null;
    const email = sanitizeEmail(raw.email);
    return { accountId, email };
  } catch {
    return { accountId: null, email: null };
  }
}

function readAccountIndexCurrentId(cockpitDir) {
  if (!cockpitDir || typeof cockpitDir !== 'string') return null;
  const dbPath = path.join(cockpitDir, 'antigravity_accounts.sqlite');
  if (!fs.existsSync(dbPath)) return null;
  const DatabaseSync = getSqliteDatabaseSync();
  if (!DatabaseSync) return null;
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const idxRow = db.prepare('SELECT state FROM account_index_state LIMIT 1').get();
    if (!idxRow || !idxRow.state) return null;
    const parsed = JSON.parse(String(idxRow.state));
    if (!parsed || typeof parsed !== 'object') return null;
    const rawId = parsed.current_id ?? parsed.current_account_id ?? parsed.account_id ?? null;
    return rawId != null && String(rawId).trim() ? String(rawId).trim() : null;
  } catch {
    return null;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
}

function syncCurrentAccountSelection(accounts, { wsCurrentId = null, currentJsonMeta = null, indexCurrentId = null } = {}) {
  const activeAccounts = accounts.filter((a) => a && !a.disabled);
  const findById = (id) => (id ? activeAccounts.find((a) => a.id === id) || null : null);
  const findByEmail = (email) => {
    if (!email) return null;
    const lower = String(email).trim().toLowerCase();
    return activeAccounts.find((a) => a.email && a.email.trim().toLowerCase() === lower) || null;
  };

  let resolvedId = null;
  if (wsCurrentId && findById(wsCurrentId)) {
    resolvedId = wsCurrentId;
  } else {
    const flagged = activeAccounts.find((a) => a.is_current === true);
    if (flagged) {
      resolvedId = flagged.id;
    } else if (currentJsonMeta && currentJsonMeta.accountId && findById(currentJsonMeta.accountId)) {
      resolvedId = currentJsonMeta.accountId;
    } else if (currentJsonMeta && currentJsonMeta.email && findByEmail(currentJsonMeta.email)) {
      resolvedId = findByEmail(currentJsonMeta.email).id;
    } else if (indexCurrentId && findById(indexCurrentId)) {
      resolvedId = indexCurrentId;
    } else {
      resolvedId = (currentJsonMeta && currentJsonMeta.accountId) || indexCurrentId || null;
    }
  }

  const syncedAccounts = accounts.map((a) => ({
    ...a,
    is_current: Boolean(!a.disabled && resolvedId && a.id === resolvedId),
  }));
  return { currentAccountId: resolvedId, accounts: syncedAccounts };
}

function readAccountsSqliteFallback(cockpitDir) {
  if (!cockpitDir || typeof cockpitDir !== 'string') {
    return { ok: false, source: 'none', currentAccountId: null, accounts: [] };
  }
  const dbPath = path.join(cockpitDir, 'antigravity_accounts.sqlite');
  if (!fs.existsSync(dbPath)) {
    return { ok: false, source: 'none', currentAccountId: null, accounts: [] };
  }
  const DatabaseSync = getSqliteDatabaseSync();
  if (!DatabaseSync) {
    return { ok: false, source: 'none', currentAccountId: null, accounts: [] };
  }

  const currentJsonMeta = readCurrentAccountJsonMeta(cockpitDir);
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    let indexCurrentId = null;
    try {
      const idxRow = db.prepare('SELECT state FROM account_index_state LIMIT 1').get();
      if (idxRow && idxRow.state) {
        const parsed = JSON.parse(String(idxRow.state));
        const rawId = parsed && (parsed.current_id ?? parsed.current_account_id ?? parsed.account_id);
        if (rawId != null && String(rawId).trim()) {
          indexCurrentId = String(rawId).trim();
        }
      }
    } catch {
      indexCurrentId = null;
    }

    const rows = db
      .prepare('SELECT account_id, email, name, last_used, plan_type FROM summaries ORDER BY position ASC')
      .all();
    const seen = new Set();
    const rawAccounts = [];
    for (const r of rows) {
      if (!r || !r.account_id) continue;
      const id = String(r.account_id).trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      rawAccounts.push({
        id,
        email: sanitizeEmail(r.email),
        name: r.name != null && String(r.name).trim() ? String(r.name).trim() : null,
        is_current: false,
        disabled: false,
        last_used: r.last_used ?? null,
        subscription_tier: r.plan_type != null && String(r.plan_type).trim() ? String(r.plan_type).trim() : null,
      });
    }
    const synced = syncCurrentAccountSelection(rawAccounts, {
      currentJsonMeta,
      indexCurrentId,
    });
    return { ok: true, source: 'sqlite', currentAccountId: synced.currentAccountId, accounts: synced.accounts };
  } catch {
    return { ok: false, source: 'none', currentAccountId: null, accounts: [] };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
}

function normalizeLiveAccountMetadata(rawAcc) {
  if (!rawAcc || typeof rawAcc !== 'object') return null;
  const id = String(rawAcc.id || rawAcc.account_id || '').trim();
  if (!id) return null;
  const disabled = Boolean(rawAcc.disabled);
  const isCurrent = disabled ? false : Boolean(rawAcc.is_current === true);
  const tierRaw =
    rawAcc.subscription_tier != null && String(rawAcc.subscription_tier).trim()
      ? String(rawAcc.subscription_tier).trim()
      : rawAcc.plan_type != null && String(rawAcc.plan_type).trim()
      ? String(rawAcc.plan_type).trim()
      : null;

  return {
    id,
    email: sanitizeEmail(rawAcc.email),
    name: rawAcc.name != null && String(rawAcc.name).trim() ? String(rawAcc.name).trim() : null,
    is_current: isCurrent,
    disabled,
    last_used: rawAcc.last_used ?? null,
    subscription_tier: tierRaw,
  };
}

/**
 * Query live Antigravity account metadata (`id`, `email`, `name`, `is_current`, `disabled`,
 * `last_used`, `subscription_tier`) from Cockpit Tools WebSocket, falling back cleanly to SQLite
 * if Cockpit Tools is currently stopped. Never reads or returns tokens.
 */
async function getLiveCockpitAccounts(options = {}) {
  const cockpitDir = resolveCockpitDir(options);
  const srv = readServerConfigInternal(cockpitDir, options);
  if (srv.ok) {
    try {
      const res = await callCockpitWs('request.get_accounts', {}, options);
      const payload = (res && res.payload) || {};
      const rawList = Array.isArray(payload.accounts) ? payload.accounts : [];
      const rawWsCurrent = payload.current_account_id ?? payload.current_id ?? null;
      const wsCurrentId =
        rawWsCurrent != null && String(rawWsCurrent).trim() ? String(rawWsCurrent).trim() : null;
      const seen = new Set();
      const rawAccounts = [];
      for (const item of rawList) {
        const clean = normalizeLiveAccountMetadata(item);
        if (!clean || seen.has(clean.id)) continue;
        seen.add(clean.id);
        rawAccounts.push(clean);
      }
      const validWsCurrent = Boolean(
        wsCurrentId && rawAccounts.some((a) => !a.disabled && a.id === wsCurrentId)
      );
      const hasValidFlagged = rawAccounts.some((a) => !a.disabled && a.is_current === true);
      const needsDiskFallback = !validWsCurrent && !hasValidFlagged;
      const currentJsonMeta = needsDiskFallback ? readCurrentAccountJsonMeta(cockpitDir) : null;
      const indexCurrentId = needsDiskFallback ? readAccountIndexCurrentId(cockpitDir) : null;
      const synced = syncCurrentAccountSelection(rawAccounts, {
        wsCurrentId,
        currentJsonMeta,
        indexCurrentId,
      });
      return {
        ok: true,
        source: 'ws',
        currentAccountId: synced.currentAccountId,
        accounts: synced.accounts,
      };
    } catch {
      // Fall through cleanly to read-only SQLite fallback
    }
  }
  return readAccountsSqliteFallback(cockpitDir);
}

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForCockpitServerReady(cockpitDir, startupTimeoutMs = DEFAULT_STARTUP_WAIT_MS, options = {}) {
  const deadline = Date.now() + startupTimeoutMs;
  while (Date.now() < deadline) {
    const srv = readServerConfigInternal(cockpitDir, options);
    if (srv.ok) return srv;
    await delay(150);
  }
  return readServerConfigInternal(cockpitDir, options);
}

/**
 * Switch the active Antigravity account via Cockpit Tools WebSocket (`request.switch_account`).
 * If Cockpit Tools is not running yet and `resolveCockpitToolsExe()` finds the binary, launches it
 * silently in the background (`detached: true, windowsHide: true`) and waits up to 4s for `server.json`.
 */
async function switchCockpitAccount(accountId, options = {}) {
  const cleanId = typeof accountId === 'string' ? accountId.trim() : '';
  if (!cleanId || !ACCOUNT_ID_RE.test(cleanId)) {
    throw new Error('Account ID chuyển đổi không hợp lệ');
  }

  const cockpitDir = resolveCockpitDir(options);
  let srv = readServerConfigInternal(cockpitDir, options);

  if (!srv.ok) {
    const exe = resolveCockpitToolsExe(options);
    if (exe) {
      const spawnImpl = typeof options.spawnFn === 'function' ? options.spawnFn : spawn;
      try {
        const child = spawnImpl(exe, [], {
          detached: true,
          windowsHide: true,
          stdio: 'ignore',
        });
        if (child && typeof child.unref === 'function') child.unref();
      } catch (err) {
        throw new Error(`Không khởi chạy được Cockpit Tools: ${redactText(err && err.message)}`);
      }
      const waitMs =
        typeof options.startupTimeoutMs === 'number' && options.startupTimeoutMs > 0
          ? options.startupTimeoutMs
          : DEFAULT_STARTUP_WAIT_MS;
      srv = await waitForCockpitServerReady(cockpitDir, waitMs, options);
    }
  }

  if (!srv.ok) {
    throw new Error('Cockpit Tools chưa chạy hoặc chưa sẵn sàng để chuyển đổi tài khoản Antigravity.');
  }

  const res = await callCockpitWs('request.switch_account', { account_id: cleanId }, options);
  const payload = (res && res.payload) || {};
  const currentAccountId =
    (typeof payload.current_account_id === 'string' && payload.current_account_id.trim()) ||
    (typeof payload.account_id === 'string' && payload.account_id.trim()) ||
    cleanId;

  return {
    ok: true,
    accountId: cleanId,
    currentAccountId,
  };
}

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
      const jwt = typeof tokens[tokenKey] === 'string' ? tokens[tokenKey] : '';
      if (!jwt || !jwt.includes('.')) continue;
      const parts = jwt.split('.');
      if (!parts[1]) continue;
      try {
        const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        if (!claims || typeof claims !== 'object') continue;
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
      } catch {
        // ignore malformed JWT payload
      }
    }
  }

  return {
    email: sanitizeEmail(email),
    planTier,
  };
}

function isRetryableRenameError(err) {
  return Boolean(err && (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'EBUSY'));
}

/**
 * Activate an isolated GPT · Codex profile by backing up `~/.codex/auth.json` to `~/.codex/auth.json.bak`
 * and atomically writing `profileDir/auth.json` to `~/.codex/auth.json`.
 * Strictly returns only non-sensitive metadata (`ok`, `email`, `planTier`, `backedUp`).
 */
function switchCodexAuthFromProfile(profileDir, targetHomeDir = path.join(os.homedir(), '.codex')) {
  if (!profileDir || typeof profileDir !== 'string' || !profileDir.trim()) {
    throw new Error('Thư mục hồ sơ GPT · Codex không hợp lệ');
  }
  if (!targetHomeDir || typeof targetHomeDir !== 'string' || !targetHomeDir.trim()) {
    throw new Error('Thư mục đích ~/.codex không hợp lệ');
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
  try {
    rawText = fs.readFileSync(srcAuthPath, 'utf8');
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('File auth.json của hồ sơ GPT · Codex bị hỏng hoặc không đúng định dạng JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
    throw new Error('File auth.json của hồ sơ GPT · Codex rỗng hoặc không hợp lệ.');
  }

  fs.mkdirSync(targetHomeDir, { recursive: true });
  const targetAuthPath = path.resolve(targetHomeDir, 'auth.json');
  const backupAuthPath = path.resolve(targetHomeDir, 'auth.json.bak');

  const meta = extractCodexAuthSafeMeta(parsed);

  if (fs.existsSync(targetAuthPath)) {
    try {
      const realSrc = fs.realpathSync(srcAuthPath);
      const realTarget = fs.realpathSync(targetAuthPath);
      const sameFile =
        process.platform === 'win32'
          ? realSrc.toLowerCase() === realTarget.toLowerCase()
          : realSrc === realTarget;
      if (sameFile) {
        return { ok: true, email: meta.email, planTier: meta.planTier, backedUp: false };
      }
    } catch {
      // proceed with copy/write
    }
  }

  let backedUp = false;
  if (fs.existsSync(targetAuthPath)) {
    const tmpBak = `${backupAuthPath}.${process.pid}.${Date.now()}.tmp`;
    fs.copyFileSync(targetAuthPath, tmpBak);
    try {
      fs.renameSync(tmpBak, backupAuthPath);
      backedUp = true;
    } catch {
      try {
        fs.copyFileSync(targetAuthPath, backupAuthPath);
        backedUp = true;
      } finally {
        try {
          if (fs.existsSync(tmpBak)) fs.unlinkSync(tmpBak);
        } catch {
          // ignore
        }
      }
    }
  }

  const tmpOut = `${targetAuthPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const formatted = JSON.stringify(parsed, null, 2) + '\n';
  fs.writeFileSync(tmpOut, formatted, { encoding: 'utf8', mode: 0o600 });

  for (let attempt = 1; attempt <= MAX_RENAME_ATTEMPTS; attempt++) {
    try {
      fs.renameSync(tmpOut, targetAuthPath);
      break;
    } catch (err) {
      if (isRetryableRenameError(err) && attempt < MAX_RENAME_ATTEMPTS) {
        const end = Date.now() + 15 * attempt;
        while (Date.now() < end) {
          // brief spin on Windows rename lock
        }
        continue;
      }
      try {
        fs.unlinkSync(tmpOut);
      } catch {
        // ignore
      }
      throw new Error(`Không ghi được auth.json sang ~/.codex: ${redactText(err && err.message)}`);
    }
  }

  return {
    ok: true,
    email: meta.email,
    planTier: meta.planTier,
    backedUp,
  };
}

module.exports = {
  resolveCockpitDir,
  resolveCockpitToolsExe,
  readServerConfig,
  readCurrentAccountJsonMeta,
  callCockpitWs,
  getLiveCockpitAccounts,
  switchCockpitAccount,
  switchCodexAuthFromProfile,
  extractCodexAuthSafeMeta,
};
