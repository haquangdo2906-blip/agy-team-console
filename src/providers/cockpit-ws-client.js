'use strict';

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { redactSecrets, stripSensitiveFields } = require('../core/redact');
const { emitStateEvent } = require('../core/event-bus');
const { ACCOUNT_ID_RE, sanitizeEmail } = require('../core/schema');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_WS_TIMEOUT_MS = 3500;
const DEFAULT_STARTUP_WAIT_MS = 4000;
const DEFAULT_HEARTBEAT_MS = 30000;
const MAX_WS_FRAME_BYTES = 16 * 1024 * 1024;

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
 * NEVER export this function or return its `authToken` field to Renderer/IPC callers.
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
      authToken: authToken || null,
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

function sendWsPing(socket) {
  if (!socket || socket.destroyed) return;
  socket.write(encodeWsFrame(0x09, Buffer.alloc(0)));
}

function closeWsCleanly(socket) {
  if (!socket || socket.destroyed) return;
  try {
    socket.write(encodeWsFrame(0x08, Buffer.alloc(0)));
    socket.end();
  } catch {
    // ignore
  }
  const timer = setTimeout(() => {
    if (!socket.destroyed) {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
    }
  }, 50);
  if (typeof timer.unref === 'function') timer.unref();
}

function createWsFrameDecoder(socket, { onMessage, onClose, onError, onPong }) {
  let recvBuf = Buffer.alloc(0);
  let fragBuffers = [];

  const feed = (chunk) => {
    if (chunk && chunk.length) {
      recvBuf = recvBuf.length ? Buffer.concat([recvBuf, chunk]) : Buffer.from(chunk);
    }
    while (recvBuf.length >= 2) {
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
        if (bigLen > BigInt(MAX_WS_FRAME_BYTES)) {
          onError(new Error('Khung dữ liệu Cockpit WebSocket vượt quá giới hạn an toàn'));
          return;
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
        if (!socket.destroyed) socket.write(encodeWsFrame(0x0a, frameData));
        continue;
      }
      if (opcode === 0x0a) {
        if (typeof onPong === 'function') onPong();
        continue;
      }
      if (opcode === 0x08) {
        onClose();
        return;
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
          if (parsed) onMessage(parsed);
        }
      }
    }
  };

  return { feed };
}

function openLoopbackWsSocket(wsPort, authToken, timeoutMs = DEFAULT_WS_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        if (req) req.destroy();
      } catch {
        // ignore
      }
      reject(new Error('Quá thời gian bắt tay WebSocket với Cockpit Tools'));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    const wsKey = crypto.randomBytes(16).toString('base64');
    const expectedAccept = crypto.createHash('sha1').update(wsKey + WS_GUID).digest('base64');
    const headers = {
      Host: `127.0.0.1:${wsPort}`,
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': wsKey,
    };
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }

    req = http.request({
      host: '127.0.0.1',
      port: wsPort,
      path: '/',
      method: 'GET',
      headers,
    });

    req.on('response', (res) => {
      res.resume();
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Cockpit Tools từ chối kết nối WebSocket (HTTP ${res.statusCode || 0})`));
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Không kết nối được Cockpit Tools WebSocket: ${redactSecrets(err && err.message)}`));
    });

    req.on('upgrade', (res, socket, head) => {
      if (settled) {
        closeWsCleanly(socket);
        return;
      }
      clearTimeout(timer);
      const acceptHeader = String(res.headers['sec-websocket-accept'] || '').trim();
      if (res.statusCode !== 101 || (acceptHeader && acceptHeader !== expectedAccept)) {
        settled = true;
        closeWsCleanly(socket);
        reject(new Error('Bắt tay WebSocket với Cockpit Tools không hợp lệ'));
        return;
      }
      settled = true;
      resolve({ socket, head: head && head.length ? Buffer.from(head) : null });
    });

    req.end();
  });
}

function buildRequestMessage(cleanType, safePayload, requestId, authToken) {
  if (cleanType === 'request.automation') {
    return {
      type: cleanType,
      payload: {
        version: safePayload.version || 1,
        requestId,
        authToken: authToken || safePayload.authToken || undefined,
        command: safePayload.command && typeof safePayload.command === 'object' ? safePayload.command : safePayload,
      },
    };
  }
  const msgPayload = {
    ...safePayload,
    request_id: requestId,
  };
  if (authToken) {
    msgPayload.auth_token = authToken;
  }
  return {
    type: cleanType,
    payload: msgPayload,
  };
}

function getMsgRequestId(msgPayload) {
  if (!msgPayload || typeof msgPayload !== 'object') return null;
  if (typeof msgPayload.request_id === 'string' && msgPayload.request_id.trim()) {
    return msgPayload.request_id.trim();
  }
  if (typeof msgPayload.requestId === 'string' && msgPayload.requestId.trim()) {
    return msgPayload.requestId.trim();
  }
  return null;
}

/**
 * Short-lived one-shot Cockpit Tools WebSocket RPC.
 * Strips sensitive fields unless internal `{ raw: true }` is explicitly requested.
 */
function callCockpitWs(type, payload = {}, options = {}) {
  const cleanType = typeof type === 'string' ? type.trim() : '';
  if (!cleanType) {
    return Promise.reject(new Error('Loại yêu cầu Cockpit WebSocket không hợp lệ'));
  }

  const cockpitDir = resolveCockpitDir(options);
  const srv = readServerConfigInternal(cockpitDir, options);
  const allowMissingToken = Boolean(options && options.allowMissingAuthToken);
  if (!srv.running || !srv.wsPort || (!srv.authToken && !allowMissingToken)) {
    return Promise.reject(new Error('Cockpit Tools hiện không chạy hoặc chưa sẵn sàng kết nối WebSocket'));
  }

  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_WS_TIMEOUT_MS;

  const safePayload = payload && typeof payload === 'object' ? { ...payload } : {};
  const requestId =
    (typeof safePayload.request_id === 'string' && safePayload.request_id.trim()) ||
    (typeof safePayload.requestId === 'string' && safePayload.requestId.trim()) ||
    crypto.randomUUID();
  const returnRaw = Boolean(options && options.raw === true);

  return new Promise((resolve, reject) => {
    let settled = false;
    let activeSocket = null;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activeSocket) {
        closeWsCleanly(activeSocket);
      }
      if (err) reject(err);
      else resolve(result);
    };

    const timer = setTimeout(() => {
      finish(new Error(`Quá thời gian chờ phản hồi từ Cockpit Tools (${cleanType})`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    openLoopbackWsSocket(srv.wsPort, srv.authToken, timeoutMs)
      .then(({ socket, head }) => {
        if (settled) {
          closeWsCleanly(socket);
          return;
        }
        activeSocket = socket;

        const handleParsedMessage = (msg) => {
          if (!msg || typeof msg !== 'object') return;
          const msgType = typeof msg.type === 'string' ? msg.type : '';
          const msgPayload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
          const msgReqId = getMsgRequestId(msgPayload);

          if (msgType === 'response.error' || msgType === 'error') {
            if (!msgReqId || msgReqId === requestId) {
              const errMsg = redactSecrets(msgPayload.message || msgPayload.error || 'Cockpit Tools trả về lỗi');
              return finish(new Error(errMsg));
            }
            return;
          }

          if (cleanType === 'request.switch_account') {
            if (msgType === 'event.switch_error') {
              if (!msgReqId || msgReqId === requestId) {
                const errMsg = redactSecrets(msgPayload.message || msgPayload.error || 'Chuyển tài khoản qua Cockpit Tools thất bại');
                return finish(new Error(errMsg));
              }
            }
            if (msgType === 'event.account_switched') {
              const targetId = safePayload.account_id ? String(safePayload.account_id) : null;
              const switchedId = msgPayload.account_id || msgPayload.current_account_id || msgPayload.id || null;
              if (!targetId || !switchedId || String(switchedId) === targetId) {
                return finish(null, {
                  type: msgType,
                  payload: returnRaw ? msgPayload : stripSensitiveFields(msgPayload),
                });
              }
            }
          }

          if (msgType.startsWith('response.')) {
            const matchesId =
              msgReqId === requestId ||
              (!msgReqId && cleanType === 'request.get_accounts' && msgType === 'response.accounts') ||
              (!msgReqId &&
                cleanType === 'request.get_accounts_with_tokens' &&
                (msgType === 'response.accounts_with_tokens' || msgType === 'response.accounts'));
            if (!matchesId) return;
            if (msgPayload.ok === false || (typeof msgPayload.error === 'string' && msgPayload.error.trim())) {
              const errMsg = redactSecrets(msgPayload.error || msgPayload.message || 'Yêu cầu Cockpit Tools thất bại');
              return finish(new Error(errMsg));
            }
            return finish(null, {
              type: msgType,
              payload: returnRaw ? msgPayload : stripSensitiveFields(msgPayload),
            });
          }
        };

        const decoder = createWsFrameDecoder(socket, {
          onMessage: handleParsedMessage,
          onClose: () => {
            if (!settled) {
              finish(new Error('Cockpit Tools đóng kết nối WebSocket trước khi phản hồi'));
            }
          },
          onError: (err) => finish(err),
        });

        socket.on('data', (chunk) => decoder.feed(chunk));
        socket.on('error', (err) => {
          finish(new Error(`Lỗi kết nối Cockpit WebSocket: ${redactSecrets(err && err.message)}`));
        });
        socket.on('close', () => {
          if (!settled) {
            finish(new Error('Kết nối Cockpit WebSocket đã đóng trước khi hoàn tất'));
          }
        });

        const helloPayload = {
          client: 'vscode-extension',
          protocol: 1,
        };
        if (srv.authToken) helloPayload.auth_token = srv.authToken;
        sendWsText(socket, JSON.stringify({ type: 'hello', payload: helloPayload }));
        sendWsText(socket, JSON.stringify(buildRequestMessage(cleanType, safePayload, requestId, srv.authToken)));

        if (head) decoder.feed(head);
      })
      .catch((err) => finish(err));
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

function normalizeAccountsResponsePayload(payload, cockpitDir) {
  const safePayload = payload && typeof payload === 'object' ? payload : {};
  const rawList = Array.isArray(safePayload.accounts) ? safePayload.accounts : [];
  const rawWsCurrent = safePayload.current_account_id ?? safePayload.current_id ?? null;
  const wsCurrentId = rawWsCurrent != null && String(rawWsCurrent).trim() ? String(rawWsCurrent).trim() : null;
  const seen = new Set();
  const rawAccounts = [];
  for (const item of rawList) {
    const clean = normalizeLiveAccountMetadata(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    rawAccounts.push(clean);
  }
  const validWsCurrent = Boolean(wsCurrentId && rawAccounts.some((a) => !a.disabled && a.id === wsCurrentId));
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
}

/**
 * Query live Antigravity account metadata from Cockpit Tools WS with read-only SQLite fallback.
 * Never reads or returns tokens.
 */
async function getAccounts(options = {}) {
  const cockpitDir = resolveCockpitDir(options);
  const srv = readServerConfigInternal(cockpitDir, options);
  if (srv.ok) {
    try {
      const res = await callCockpitWs('request.get_accounts', {}, options);
      return normalizeAccountsResponsePayload((res && res.payload) || {}, cockpitDir);
    } catch {
      // Fall through cleanly to read-only SQLite fallback
    }
  }
  return readAccountsSqliteFallback(cockpitDir);
}

/**
 * MAIN-PROCESS INTERNAL USE ONLY.
 * Fetch Antigravity accounts including OAuth tokens (`request.get_accounts_with_tokens`)
 * for local `state.vscdb` seeding. NEVER log or forward these tokens over IPC.
 */
async function getAccountsWithTokens(options = {}) {
  const cockpitDir = resolveCockpitDir(options);
  const srv = readServerConfigInternal(cockpitDir, options);
  if (!srv.ok) {
    throw new Error('Cockpit Tools chưa chạy hoặc thiếu auth_token để lấy token tài khoản');
  }
  const res = await callCockpitWs('request.get_accounts_with_tokens', {}, { ...options, raw: true });
  const payload = (res && res.payload) || {};
  const list = Array.isArray(payload.accounts) ? payload.accounts : [];
  return {
    ok: true,
    source: 'ws',
    currentAccountId: payload.current_account_id || payload.current_id || null,
    accounts: list.map((acc) => normalizeTokenAccount(acc)).filter(Boolean),
  };
}

function normalizeTokenAccount(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || raw.account_id || '').trim();
  const email = sanitizeEmail(raw.email);
  if (!id && !email) return null;
  const tokenObj = raw.token && typeof raw.token === 'object' ? raw.token : raw;
  const accessToken = tokenObj.access_token || tokenObj.accessToken || raw.access_token || raw.accessToken || null;
  const refreshToken = tokenObj.refresh_token || tokenObj.refreshToken || raw.refresh_token || raw.refreshToken || null;
  const rawExpiry =
    tokenObj.expiry_timestamp ??
    tokenObj.expires_at ??
    tokenObj.expiresAt ??
    raw.expiry_timestamp ??
    raw.expires_at ??
    raw.expiresAt ??
    null;
  let expiryTimestamp = null;
  if (typeof rawExpiry === 'number' && Number.isFinite(rawExpiry) && rawExpiry > 0) {
    expiryTimestamp = rawExpiry >= 1e12 ? Math.floor(rawExpiry / 1000) : Math.floor(rawExpiry);
  } else if (typeof rawExpiry === 'string' && rawExpiry.trim()) {
    const parsedMs = /^\d+$/.test(rawExpiry.trim()) ? Number(rawExpiry.trim()) : Date.parse(rawExpiry.trim());
    if (Number.isFinite(parsedMs) && parsedMs > 0) {
      expiryTimestamp = parsedMs >= 1e12 ? Math.floor(parsedMs / 1000) : Math.floor(parsedMs);
    }
  }
  return {
    id: id || email,
    email,
    name: raw.name != null && String(raw.name).trim() ? String(raw.name).trim() : null,
    accessToken: typeof accessToken === 'string' && accessToken.trim() ? accessToken.trim() : null,
    refreshToken: typeof refreshToken === 'string' && refreshToken.trim() ? refreshToken.trim() : null,
    tokenType: tokenObj.token_type || tokenObj.tokenType || 'Bearer',
    expiryTimestamp,
    projectId: tokenObj.project_id || tokenObj.projectId || raw.project_id || raw.projectId || null,
    isGcpTos: Boolean(tokenObj.is_gcp_tos ?? tokenObj.isGcpTos ?? raw.is_gcp_tos ?? raw.isGcpTos),
    subscriptionTier: raw.subscription_tier || raw.plan_type || null,
    isCurrent: Boolean(raw.is_current),
    disabled: Boolean(raw.disabled),
  };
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

async function ensureCockpitRunning(options = {}) {
  const cockpitDir = resolveCockpitDir(options);
  let srv = readServerConfigInternal(cockpitDir, options);
  if (srv.ok) return srv;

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
      throw new Error(`Không khởi chạy được Cockpit Tools: ${redactSecrets(err && err.message)}`);
    }
    const waitMs =
      typeof options.startupTimeoutMs === 'number' && options.startupTimeoutMs > 0
        ? options.startupTimeoutMs
        : DEFAULT_STARTUP_WAIT_MS;
    srv = await waitForCockpitServerReady(cockpitDir, waitMs, options);
  }
  return srv;
}

async function switchAccount(accountId, options = {}) {
  const cleanId = typeof accountId === 'string' ? accountId.trim() : '';
  if (!cleanId || !ACCOUNT_ID_RE.test(cleanId)) {
    throw new Error('Account ID chuyển đổi không hợp lệ');
  }

  const srv = await ensureCockpitRunning(options);
  if (!srv.ok) {
    throw new Error('Cockpit Tools chưa chạy hoặc chưa sẵn sàng để chuyển đổi tài khoản Antigravity.');
  }

  try {
    const res = await callCockpitWs('request.switch_account', { account_id: cleanId }, options);
    const payload = (res && res.payload) || {};
    const currentAccountId =
      (typeof payload.current_account_id === 'string' && payload.current_account_id.trim()) ||
      (typeof payload.account_id === 'string' && payload.account_id.trim()) ||
      cleanId;

    emitStateEvent('cockpit:switched', { accountId: cleanId, currentAccountId });
    return {
      ok: true,
      accountId: cleanId,
      currentAccountId,
    };
  } catch (err) {
    emitStateEvent('cockpit:error', {
      operation: 'switch',
      accountId: cleanId,
      error: redactSecrets(err && err.message),
    });
    throw err;
  }
}

/**
 * Send a Cockpit Tools v1 automation command (`request.automation`) with graceful
 * fallback to legacy `request.get_accounts` / `request.switch_account` when `auth_token` is absent.
 */
async function sendAutomation(command, options = {}) {
  if (!command || typeof command !== 'object' || !command.operation) {
    throw new Error('Lệnh automation Cockpit Tools không hợp lệ');
  }
  const operation = String(command.operation).trim();
  const allowedOps = new Set(['quota', 'switch', 'switch_and_start', 'list', 'health']);
  if (!allowedOps.has(operation)) {
    throw new Error(`Thao tác automation không được hỗ trợ: ${operation}`);
  }

  const cockpitDir = resolveCockpitDir(options);
  const srv = readServerConfigInternal(cockpitDir, options);

  if (!srv.authToken) {
    if (operation === 'list') {
      return { ok: true, fallback: true, ...(await getAccounts(options)) };
    }
    if (operation === 'switch' || operation === 'switch_and_start') {
      const targetId = command.accountId || command.account_id;
      if (!targetId) throw new Error('Thiếu accountId cho thao tác switch');
      const res = await callCockpitWs(
        'request.switch_account',
        { account_id: String(targetId).trim() },
        { ...options, allowMissingAuthToken: true }
      );
      const payload = (res && res.payload) || {};
      return {
        ok: true,
        fallback: true,
        accountId: String(targetId).trim(),
        currentAccountId: payload.current_account_id || payload.account_id || String(targetId).trim(),
      };
    }
    if (operation === 'health') {
      return { ok: srv.running, fallback: true, wsPort: srv.wsPort, pid: srv.pid, version: srv.version };
    }
    throw new Error('Cockpit Tools thiếu auth_token để thực thi automation quota');
  }

  if (!srv.ok) {
    throw new Error('Cockpit Tools hiện không chạy hoặc chưa sẵn sàng kết nối WebSocket');
  }

  const normalizedCmd = { ...command, operation };
  if (operation === 'quota' && normalizedCmd.refresh === undefined) {
    normalizedCmd.refresh = true;
  }

  try {
    const res = await callCockpitWs(
      'request.automation',
      {
        version: 1,
        authToken: srv.authToken,
        command: normalizedCmd,
      },
      options
    );
    const payload = (res && res.payload) || {};
    if (operation === 'quota') {
      emitStateEvent('cockpit:changed', { source: 'automation', operation: 'quota', platform: normalizedCmd.platform || 'antigravity' });
    } else if (operation === 'switch' || operation === 'switch_and_start') {
      emitStateEvent('cockpit:switched', { source: 'automation', operation, accountId: normalizedCmd.accountId || normalizedCmd.account_id || null });
    }
    return { ok: true, type: res.type, ...payload };
  } catch (err) {
    const msg = String((err && err.message) || '');
    if (options.fallbackOnUnsupported !== false && /unknown|unsupported|not implemented/i.test(msg)) {
      if (operation === 'list') return { ok: true, fallback: true, ...(await getAccounts(options)) };
      if (operation === 'switch' || operation === 'switch_and_start') {
        const targetId = command.accountId || command.account_id;
        return { ok: true, fallback: true, ...(await switchAccount(targetId, options)) };
      }
      if (operation === 'health') {
        return { ok: srv.running, fallback: true, wsPort: srv.wsPort, pid: srv.pid, version: srv.version };
      }
    }
    emitStateEvent('cockpit:error', { operation, error: redactSecrets(msg) });
    throw err;
  }
}

/**
 * Long-lived Cockpit Tools WebSocket client with 30s heartbeat ping,
 * unref'd reconnect backoff, and automatic event forwarding to `event-bus`.
 */
class PersistentCockpitWsClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = { ...options };
    this.heartbeatMs =
      typeof options.heartbeatMs === 'number' && options.heartbeatMs > 0 ? options.heartbeatMs : DEFAULT_HEARTBEAT_MS;
    this.minBackoffMs =
      typeof options.minBackoffMs === 'number' && options.minBackoffMs >= 50 ? options.minBackoffMs : 500;
    this.maxBackoffMs =
      typeof options.maxBackoffMs === 'number' && options.maxBackoffMs >= this.minBackoffMs ? options.maxBackoffMs : 15000;
    this.requestTimeoutMs =
      typeof options.requestTimeoutMs === 'number' && options.requestTimeoutMs > 0 ? options.requestTimeoutMs : 5000;
    this.autoReconnect = options.reconnect !== false;
    this.autoEmitBus = options.autoEmitBus !== false;

    this.socket = null;
    this.closed = false;
    this.connected = false;
    this.connectingPromise = null;
    this.heartbeatTimer = null;
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
    this.pending = new Map();
    this.activeSrv = null;
  }

  _emitBus(eventName, payload) {
    if (this.autoEmitBus) {
      emitStateEvent(eventName, payload);
    }
  }

  _clearTimers() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  _rejectAllPending(reason) {
    const err = reason instanceof Error ? reason : new Error(redactSecrets(String(reason || 'Kết nối WebSocket đã đóng')));
    for (const [reqId, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      this.pending.delete(reqId);
      entry.reject(err);
    }
  }

  _scheduleReconnect() {
    if (this.closed || !this.autoReconnect || this.reconnectTimer) return;
    const delayMs = Math.min(this.maxBackoffMs, this.minBackoffMs * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 8);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closed) {
        this.connect().catch(() => {});
      }
    }, delayMs);
    if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref();
  }

  _handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    const msgType = typeof msg.type === 'string' ? msg.type : '';
    const msgPayload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
    const msgReqId = getMsgRequestId(msgPayload);

    if (msgType === 'event.ready') {
      const safe = stripSensitiveFields(msgPayload);
      this.emit('ready', safe);
      this._emitBus('cockpit:changed', { source: 'ws', event: 'ready', ...safe });
      return;
    }

    if (msgType === 'event.data_changed') {
      const safe = stripSensitiveFields(msgPayload);
      this.emit('data_changed', safe);
      this._emitBus('cockpit:changed', { source: 'ws', event: 'data_changed', ...safe });
      return;
    }

    if (msgType === 'event.account_switched') {
      const safe = stripSensitiveFields(msgPayload);
      this.emit('account_switched', safe);
      this._emitBus('cockpit:switched', { source: 'ws', ...safe });
      for (const [reqId, entry] of this.pending.entries()) {
        if (entry.type !== 'request.switch_account') continue;
        const targetId = entry.meta && entry.meta.accountId ? String(entry.meta.accountId) : null;
        const switchedId = msgPayload.account_id || msgPayload.current_account_id || msgPayload.id || null;
        if (!targetId || !switchedId || String(switchedId) === targetId) {
          clearTimeout(entry.timer);
          this.pending.delete(reqId);
          entry.resolve({ type: msgType, payload: entry.raw ? msgPayload : safe });
        }
      }
      return;
    }

    if (msgType === 'event.switch_error') {
      const errMsg = redactSecrets(msgPayload.message || msgPayload.error || 'Chuyển tài khoản qua Cockpit Tools thất bại');
      const safe = stripSensitiveFields(msgPayload);
      this.emit('switch_error', { ...safe, error: errMsg });
      this._emitBus('cockpit:error', { source: 'ws', event: 'switch_error', ...safe, error: errMsg });
      if (msgReqId && this.pending.has(msgReqId)) {
        const entry = this.pending.get(msgReqId);
        clearTimeout(entry.timer);
        this.pending.delete(msgReqId);
        entry.reject(new Error(errMsg));
      } else {
        for (const [reqId, entry] of this.pending.entries()) {
          if (entry.type !== 'request.switch_account') continue;
          clearTimeout(entry.timer);
          this.pending.delete(reqId);
          entry.reject(new Error(errMsg));
        }
      }
      return;
    }

    if (msgType === 'response.error' || msgType === 'error') {
      const errMsg = redactSecrets(msgPayload.message || msgPayload.error || 'Cockpit Tools trả về lỗi');
      if (msgReqId && this.pending.has(msgReqId)) {
        const entry = this.pending.get(msgReqId);
        clearTimeout(entry.timer);
        this.pending.delete(msgReqId);
        entry.reject(new Error(errMsg));
      } else {
        this._emitBus('cockpit:error', { source: 'ws', error: errMsg });
      }
      return;
    }

    if (msgType.startsWith('response.')) {
      let targetEntry = msgReqId && this.pending.has(msgReqId) ? this.pending.get(msgReqId) : null;
      let matchedKey = msgReqId;
      if (!targetEntry && !msgReqId) {
        for (const [reqId, entry] of this.pending.entries()) {
          if (
            (entry.type === 'request.get_accounts' && msgType === 'response.accounts') ||
            (entry.type === 'request.get_accounts_with_tokens' &&
              (msgType === 'response.accounts_with_tokens' || msgType === 'response.accounts'))
          ) {
            targetEntry = entry;
            matchedKey = reqId;
            break;
          }
        }
      }
      if (!targetEntry) return;
      clearTimeout(targetEntry.timer);
      this.pending.delete(matchedKey);
      if (msgPayload.ok === false || (typeof msgPayload.error === 'string' && msgPayload.error.trim())) {
        const errMsg = redactSecrets(msgPayload.error || msgPayload.message || 'Yêu cầu Cockpit Tools thất bại');
        targetEntry.reject(new Error(errMsg));
        return;
      }
      targetEntry.resolve({
        type: msgType,
        payload: targetEntry.raw ? msgPayload : stripSensitiveFields(msgPayload),
      });
    }
  }

  async connect() {
    if (this.closed) throw new Error('PersistentCockpitWsClient đã đóng');
    if (this.connected && this.socket && !this.socket.destroyed) return true;
    if (this.connectingPromise) return this.connectingPromise;

    this.connectingPromise = (async () => {
      const cockpitDir = resolveCockpitDir(this.options);
      const srv = readServerConfigInternal(cockpitDir, this.options);
      if (!srv.running || !srv.wsPort || !srv.authToken) {
        this._scheduleReconnect();
        return false;
      }

      const { socket, head } = await openLoopbackWsSocket(srv.wsPort, srv.authToken, this.requestTimeoutMs);
      if (this.closed) {
        closeWsCleanly(socket);
        return false;
      }

      this.socket = socket;
      this.activeSrv = srv;
      this.connected = true;
      this.reconnectAttempt = 0;

      const decoder = createWsFrameDecoder(socket, {
        onMessage: (msg) => this._handleMessage(msg),
        onClose: () => {
          this.connected = false;
          this._clearTimers();
          this._rejectAllPending('Cockpit Tools đã đóng kết nối WebSocket');
          this._scheduleReconnect();
        },
        onError: (err) => {
          this._emitBus('cockpit:error', { source: 'ws', error: redactSecrets(err && err.message) });
        },
      });

      socket.on('data', (chunk) => decoder.feed(chunk));
      socket.on('error', (err) => {
        this._emitBus('cockpit:error', { source: 'ws', error: redactSecrets(err && err.message) });
      });
      socket.on('close', () => {
        const wasConnected = this.connected;
        this.connected = false;
        this.socket = null;
        this._clearTimers();
        this._rejectAllPending('Kết nối Cockpit WebSocket đã đóng');
        if (wasConnected) this.emit('disconnect');
        this._scheduleReconnect();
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

      this.heartbeatTimer = setInterval(() => {
        if (this.socket && !this.socket.destroyed) {
          sendWsPing(this.socket);
        }
      }, this.heartbeatMs);
      if (typeof this.heartbeatTimer.unref === 'function') this.heartbeatTimer.unref();

      if (head) decoder.feed(head);
      this.emit('connect');
      return true;
    })();

    try {
      return await this.connectingPromise;
    } catch (err) {
      this._scheduleReconnect();
      throw err;
    } finally {
      this.connectingPromise = null;
    }
  }

  async request(type, payload = {}, opts = {}) {
    if (this.closed) throw new Error('PersistentCockpitWsClient đã đóng');
    const cleanType = typeof type === 'string' ? type.trim() : '';
    if (!cleanType) throw new Error('Loại yêu cầu Cockpit WebSocket không hợp lệ');

    if (!this.connected || !this.socket || this.socket.destroyed) {
      const ok = await this.connect();
      if (!ok || !this.socket || this.socket.destroyed) {
        throw new Error('Cockpit Tools hiện không chạy hoặc chưa sẵn sàng kết nối WebSocket');
      }
    }

    const safePayload = payload && typeof payload === 'object' ? { ...payload } : {};
    const requestId =
      (typeof safePayload.request_id === 'string' && safePayload.request_id.trim()) ||
      (typeof safePayload.requestId === 'string' && safePayload.requestId.trim()) ||
      crypto.randomUUID();
    const timeoutMs =
      typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
        ? opts.timeoutMs
        : this.requestTimeoutMs;
    const authToken = (this.activeSrv && this.activeSrv.authToken) || null;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Quá thời gian chờ phản hồi từ Cockpit Tools (${cleanType})`));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      this.pending.set(requestId, {
        type: cleanType,
        raw: Boolean(opts && opts.raw === true),
        meta: { accountId: safePayload.account_id || safePayload.accountId || null },
        resolve,
        reject,
        timer,
      });

      try {
        sendWsText(this.socket, JSON.stringify(buildRequestMessage(cleanType, safePayload, requestId, authToken)));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(new Error(`Không gửi được yêu cầu WebSocket: ${redactSecrets(err && err.message)}`));
      }
    });
  }

  async getAccounts(opts = {}) {
    const cockpitDir = resolveCockpitDir({ ...this.options, ...opts });
    try {
      const res = await this.request('request.get_accounts', {}, opts);
      return normalizeAccountsResponsePayload((res && res.payload) || {}, cockpitDir);
    } catch {
      return readAccountsSqliteFallback(cockpitDir);
    }
  }

  async getAccountsWithTokens(opts = {}) {
    const res = await this.request('request.get_accounts_with_tokens', {}, { ...opts, raw: true });
    const payload = (res && res.payload) || {};
    const list = Array.isArray(payload.accounts) ? payload.accounts : [];
    return {
      ok: true,
      source: 'ws',
      currentAccountId: payload.current_account_id || payload.current_id || null,
      accounts: list.map((acc) => normalizeTokenAccount(acc)).filter(Boolean),
    };
  }

  async switchAccount(accountId, opts = {}) {
    const cleanId = typeof accountId === 'string' ? accountId.trim() : '';
    if (!cleanId || !ACCOUNT_ID_RE.test(cleanId)) {
      throw new Error('Account ID chuyển đổi không hợp lệ');
    }
    const res = await this.request('request.switch_account', { account_id: cleanId }, opts);
    const payload = (res && res.payload) || {};
    const currentAccountId =
      (typeof payload.current_account_id === 'string' && payload.current_account_id.trim()) ||
      (typeof payload.account_id === 'string' && payload.account_id.trim()) ||
      cleanId;
    return { ok: true, accountId: cleanId, currentAccountId };
  }

  getAutomationStatus(opts = {}) {
    const status = getAutomationStatus({ ...this.options, ...opts });
    const socketOpen = Boolean(this.connected && this.socket && !this.socket.destroyed);
    const hasToken = Boolean((this.activeSrv && this.activeSrv.authToken) || status.hasAuthToken);
    const connected = Boolean(socketOpen || status.connected);
    return {
      ...status,
      connected,
      hasAuthToken: hasToken,
      canAutomate: Boolean(connected && hasToken),
    };
  }

  hasAutomationReady(opts = {}) {
    return Boolean(this.getAutomationStatus(opts).canAutomate);
  }

  async sendAutomation(command, opts = {}) {
    if (!command || typeof command !== 'object' || !command.operation) {
      throw new Error('Lệnh automation Cockpit Tools không hợp lệ');
    }
    const authToken = (this.activeSrv && this.activeSrv.authToken) || null;
    if (!authToken) {
      return sendAutomation(command, { ...this.options, ...opts });
    }
    const res = await this.request(
      'request.automation',
      { version: 1, authToken, command },
      opts
    );
    return { ok: true, type: res.type, ...(res.payload || {}) };
  }

  close() {
    this.closed = true;
    this.connected = false;
    this._clearTimers();
    this._rejectAllPending('PersistentCockpitWsClient đã đóng');
    if (this.socket) {
      closeWsCleanly(this.socket);
      this.socket = null;
    }
  }
}

/**
 * Non-secret Cockpit automation readiness status (`{ connected, hasAuthToken, canAutomate }`).
 * Never exposes raw `auth_token`.
 */
function getAutomationStatus(options = {}) {
  const cockpitDir = resolveCockpitDir(options);
  const srv = readServerConfigInternal(cockpitDir, options);
  const connected = Boolean(srv.running && srv.wsPort);
  const hasAuthToken = Boolean(srv.authToken);
  return {
    connected,
    hasAuthToken,
    canAutomate: Boolean(connected && hasAuthToken && srv.ok),
    running: Boolean(srv.running),
    wsPort: srv.wsPort,
    pid: srv.pid,
    version: srv.version,
  };
}

function hasAutomationReady(options = {}) {
  return Boolean(getAutomationStatus(options).canAutomate);
}

module.exports = {
  resolveCockpitDir,
  resolveCockpitToolsExe,
  readServerConfig,
  readCurrentAccountJsonMeta,
  getAutomationStatus,
  hasAutomationReady,
  callCockpitWs,
  getAccounts,
  getLiveCockpitAccounts: getAccounts,
  getAccountsWithTokens,
  switchAccount,
  switchCockpitAccount: switchAccount,
  sendAutomation,
  PersistentCockpitWsClient,
};
