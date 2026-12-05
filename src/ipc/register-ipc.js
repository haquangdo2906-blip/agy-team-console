'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const status = require('../lib/status');
const store = require('../lib/store');
const swarm = require('../lib/swarm');
const office = require('../lib/office');
const lsDaemonRegistry = require('../providers/ls-daemon-registry');
const surfaceLauncher = require('../providers/surface-launcher');
const planner = require('../orchestrator/execution-planner');
const promptBuilder = require('../orchestrator/prompt-builder');
const multiDispatch = require('../orchestrator/multi-dispatch');

let cockpit = null;
try {
  cockpit = require('../lib/cockpit');
} catch {
  cockpit = null;
}

let cockpitWsClient = null;
try {
  cockpitWsClient = require('../providers/cockpit-ws-client');
} catch {
  cockpitWsClient = null;
}

let eventBus = null;
try {
  eventBus = require('../core/event-bus');
} catch {
  eventBus = null;
}

let redactMod = null;
try {
  redactMod = require('../core/redact');
} catch {
  redactMod = null;
}

let schemaMod = null;
try {
  schemaMod = require('../core/schema');
} catch {
  schemaMod = null;
}

const MAX_IPC_AGENTS = 16;
const MAX_IPC_TITLE_LEN = 240;
const MAX_IPC_GOAL_LEN = 8000;
const MAX_IPC_PROJECT_LEN = 1024;
const MAX_IPC_MISSION_LEN = 8000;

function sanitizeTaskDtoFromRenderer(rawT, { allowMissing = false } = {}) {
  if (rawT == null && allowMissing) return {};
  if (!rawT || typeof rawT !== 'object' || Array.isArray(rawT)) {
    throw new Error('Dữ liệu công việc không hợp lệ');
  }
  const base =
    schemaMod && typeof schemaMod.sanitizeTaskFromRenderer === 'function'
      ? schemaMod.sanitizeTaskFromRenderer(rawT)
      : { ...rawT };

  // Strip Main-managed runtime session fields so renderer can never spoof them
  delete base.secondarySessions;
  delete base.primarySession;
  delete base.runVersion;
  delete base.runStartedAt;

  if (typeof base.title === 'string' && base.title.length > MAX_IPC_TITLE_LEN) {
    throw new Error(`Tiêu đề công việc vượt quá ${MAX_IPC_TITLE_LEN} ký tự`);
  }
  if (typeof base.goal === 'string' && base.goal.length > MAX_IPC_GOAL_LEN) {
    throw new Error(`Mục tiêu công việc vượt quá ${MAX_IPC_GOAL_LEN} ký tự`);
  }
  if (typeof base.project === 'string' && base.project.length > MAX_IPC_PROJECT_LEN) {
    throw new Error(`Đường dẫn dự án vượt quá ${MAX_IPC_PROJECT_LEN} ký tự`);
  }
  if (Array.isArray(base.agents)) {
    if (base.agents.length > MAX_IPC_AGENTS) {
      throw new Error(`Số lượng agent vượt quá giới hạn tối đa (${MAX_IPC_AGENTS})`);
    }
    base.agents = base.agents.map((a) => {
      if (!a || typeof a !== 'object' || Array.isArray(a)) {
        throw new Error('Cấu hình agent không hợp lệ');
      }
      if (typeof a.mission === 'string' && a.mission.length > MAX_IPC_MISSION_LEN) {
        throw new Error(`Nhiệm vụ agent vượt quá ${MAX_IPC_MISSION_LEN} ký tự`);
      }
      return {
        ...(typeof a.name === 'string' ? { name: a.name.slice(0, 64) } : {}),
        ...(typeof a.model === 'string' ? { model: a.model.slice(0, 128) } : {}),
        ...(typeof a.mission === 'string' ? { mission: a.mission } : {}),
        ...(a.nickId != null ? { nickId: String(a.nickId).slice(0, 80) } : {}),
      };
    });
  }
  return base;
}

function redactSafe(msg) {
  if (typeof status.redactSecrets === 'function') return status.redactSecrets(msg);
  if (redactMod && typeof redactMod.redactSecrets === 'function') return redactMod.redactSecrets(msg);
  if (typeof office.redactSecrets === 'function') return office.redactSecrets(msg);
  return String(msg ?? '');
}

function normalizeRealPath(p) {
  let resolved;
  try {
    resolved = fs.realpathSync(p);
  } catch {
    resolved = path.resolve(p);
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

const DEFAULT_EXPECTED_RENDERER = normalizeRealPath(path.join(__dirname, '..', 'renderer', 'index.html'));

function isTrustedIpcEvent(event, win, expectedRendererPath = DEFAULT_EXPECTED_RENDERER) {
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
  if (!event || !win.webContents || event.sender !== win.webContents) return false;
  if (!event.senderFrame || event.senderFrame !== win.webContents.mainFrame) return false;
  if (typeof event.senderFrame.url !== 'string' || !event.senderFrame.url.startsWith('file:')) return false;
  try {
    const senderPath = fileURLToPath(event.senderFrame.url);
    return normalizeRealPath(senderPath) === expectedRendererPath;
  } catch {
    return false;
  }
}

function ensureSafeNickId(nickInput) {
  const rawId = nickInput && typeof nickInput.id === 'string' ? nickInput.id.trim() : '';
  if (rawId && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(rawId)) return rawId;
  const base =
    String((nickInput && (nickInput.label || nickInput.authMode)) || 'nick')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'nick';
  return `${base}-${Date.now().toString(36).slice(-5)}`.slice(0, 39);
}

function createIsolatedNickProfileDir(id) {
  fs.mkdirSync(store.DATA_DIR, { recursive: true });
  const realDataDir = fs.realpathSync(store.DATA_DIR);
  const nicksRoot = path.join(store.DATA_DIR, 'nicks');
  if (fs.existsSync(nicksRoot)) {
    if (fs.lstatSync(nicksRoot).isSymbolicLink()) {
      throw new Error('Thư mục nicks không được là symlink hoặc junction');
    }
    const rootRel = path.relative(realDataDir, fs.realpathSync(nicksRoot));
    if (!rootRel || rootRel.startsWith('..') || path.isAbsolute(rootRel)) {
      throw new Error('Thư mục nicks thoát ra ngoài vùng dữ liệu an toàn');
    }
  } else {
    fs.mkdirSync(nicksRoot, { recursive: true });
  }
  const realRoot = fs.realpathSync(nicksRoot);
  const target = path.resolve(
    typeof store.nickProfileDir === 'function' ? store.nickProfileDir(id) : path.join(nicksRoot, id)
  );
  const lexRel = path.relative(path.resolve(nicksRoot), target);
  if (!lexRel || lexRel.startsWith('..') || path.isAbsolute(lexRel)) {
    throw new Error('Thư mục profile thoát ra ngoài vùng dữ liệu an toàn');
  }
  let probe = target;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.lstatSync(probe).isSymbolicLink()) {
    throw new Error('Thư mục profile hoặc thư mục cha không được là symlink hoặc junction');
  }
  const ancRel = path.relative(realRoot, fs.realpathSync(probe));
  if (ancRel.startsWith('..') || path.isAbsolute(ancRel)) {
    throw new Error('Thư mục tổ tiên của profile thoát ra ngoài vùng dữ liệu an toàn');
  }
  fs.mkdirSync(target, { recursive: true });
  const realTarget = fs.realpathSync(target);
  const rel = path.relative(realRoot, realTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Thư mục profile thoát ra ngoài vùng dữ liệu an toàn');
  }
  return realTarget;
}

function registerIpc(ctx = {}) {
  const electron = ctx.electron || require('electron');
  const ipcMain = ctx.ipcMain || electron.ipcMain;
  const dialog = ctx.dialog || electron.dialog;
  const clipboard = ctx.clipboard || electron.clipboard;
  const shell = ctx.shell || electron.shell;
  const getMainWin = typeof ctx.getMainWin === 'function' ? ctx.getMainWin : () => ctx.mainWin || null;
  const getOfficeView = typeof ctx.getOfficeView === 'function' ? ctx.getOfficeView : () => ctx.officeView || null;
  const expectedRendererPath = ctx.expectedRendererPath || DEFAULT_EXPECTED_RENDERER;
  const liveOverlay = ctx.liveOverlay;
  const officeBridge = ctx.officeBridge || null;
  const wsClientImpl = ctx.cockpitWsClient || cockpitWsClient;
  const eventBusImpl = ctx.eventBus || eventBus;

  function syncOfficeAgentsSafe() {
    if (officeBridge && typeof officeBridge.syncNow === 'function') {
      try {
        return officeBridge.syncNow();
      } catch {
        return null;
      }
    }
    return null;
  }

  const activePoolLocks = new Map();
  let poolMutexChain = Promise.resolve();

  function withPoolLock(fn) {
    const run = () => Promise.resolve().then(fn);
    const next = poolMutexChain.then(run, run);
    poolMutexChain = next.catch(() => {});
    return next;
  }

  function pruneStalePoolLocks(persisted) {
    const byId = new Map(persisted.map((t) => [t.id, t]));
    const now = Date.now();
    for (const [lockedTaskId, lockInfo] of activePoolLocks.entries()) {
      const task = byId.get(lockedTaskId);
      if ((!task || task.status !== 'running') && now - lockInfo.lockedAt > 15000) {
        activePoolLocks.delete(lockedTaskId);
      }
    }
  }

  function pushStateEvent(evt) {
    const win = getMainWin();
    if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
      win.webContents.send('state:event', evt);
    }
  }

  function emitBusEvent(type, payload) {
    try {
      if (eventBusImpl && typeof eventBusImpl.emitStateEvent === 'function') {
        eventBusImpl.emitStateEvent(type, payload);
        return;
      }
      if (eventBusImpl && typeof eventBusImpl.emit === 'function') {
        eventBusImpl.emit('state:event', { type, payload });
        return;
      }
    } catch {
      // ignore
    }
    pushStateEvent({ type, payload });
  }

  const busUnsubscribers = [];
  if (eventBusImpl) {
    if (typeof eventBusImpl.onStateEvent === 'function') {
      const unsub = eventBusImpl.onStateEvent((evt) => pushStateEvent(evt));
      if (typeof unsub === 'function') busUnsubscribers.push(unsub);
    } else if (eventBusImpl.bus && typeof eventBusImpl.bus.on === 'function') {
      for (const evtName of ['cockpit:changed', 'cockpit:switched', 'cockpit:error', 'task:progress', 'nick:updated', 'state:event']) {
        const handler = (payload) => {
          if (evtName === 'state:event' && payload && typeof payload === 'object' && payload.type) {
            pushStateEvent(payload);
          } else {
            pushStateEvent({ type: evtName, payload });
          }
        };
        eventBusImpl.bus.on(evtName, handler);
        busUnsubscribers.push(() => eventBusImpl.bus.removeListener(evtName, handler));
      }
    }
  }

  function handleIpc(channel, handler) {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedIpcEvent(event, getMainWin(), expectedRendererPath)) {
        throw new Error('Unauthorized IPC sender');
      }
      return handler(event, ...args);
    });
  }

  async function buildNickCatalogResponse() {
    const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
    const nicks = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
    const availableNickModels = typeof store.availableNickModels === 'function' ? store.availableNickModels(nicks) : [];
    return { nicks, availableNickModels };
  }

  async function resolveNickRecord(idOrObj) {
    const rawId =
      typeof idOrObj === 'string'
        ? idOrObj
        : idOrObj && typeof idOrObj === 'object' && typeof idOrObj.id === 'string'
        ? idOrObj.id
        : '';
    const nickId = rawId.trim();
    if (!nickId || !/^[A-Za-z0-9._:-]{1,80}$/.test(nickId)) {
      throw new Error('Nick ID không hợp lệ');
    }
    const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
    const catalog = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
    let nick = catalog.find((n) => planner.nickMatchesId(n, nickId)) || saved.find((n) => n && n.id === nickId) || null;
    if (!nick && nickId === 'ag-default') nick = { id: 'ag-default', provider: 'antigravity', authMode: 'ag-default', isCurrent: true };
    if (!nick && nickId === 'codex-default') nick = { id: 'codex-default', provider: 'gpt', authMode: 'codex-default', isCurrent: true };
    if (!nick && /^ag-ck-[a-z0-9_-]{1,34}$/i.test(nickId)) {
      nick = { id: nickId, label: nickId, provider: 'antigravity', authMode: 'ag-profile', builtIn: true };
    }
    if (!nick && /^cx-ck-[a-z0-9_-]{1,34}$/i.test(nickId)) {
      nick = { id: nickId, label: nickId, provider: 'gpt', authMode: 'codex-home', builtIn: true };
    }
    if (!nick) throw new Error('Không tìm thấy hồ sơ nick.');
    return { nick, catalog, saved };
  }

  function hasCockpitAutomationAuth() {
    if (!wsClientImpl || typeof wsClientImpl.sendAutomation !== 'function') return false;
    if (typeof wsClientImpl.hasAutomationReady === 'function') {
      return Boolean(wsClientImpl.hasAutomationReady());
    }
    if (typeof wsClientImpl.getAutomationStatus === 'function') {
      const st = wsClientImpl.getAutomationStatus();
      return Boolean(st && (st.canAutomate || st.hasAuthToken));
    }
    if (cockpitWsClient && typeof cockpitWsClient.hasAutomationReady === 'function') {
      return Boolean(cockpitWsClient.hasAutomationReady());
    }
    if (cockpitWsClient && typeof cockpitWsClient.getAutomationStatus === 'function') {
      const st = cockpitWsClient.getAutomationStatus();
      return Boolean(st && (st.canAutomate || st.hasAuthToken));
    }
    if (typeof wsClientImpl.readServerConfig === 'function') {
      const srv = wsClientImpl.readServerConfig();
      return Boolean(srv && srv.ok && srv.running);
    }
    if (cockpitWsClient && typeof cockpitWsClient.readServerConfig === 'function') {
      const srv = cockpitWsClient.readServerConfig();
      return Boolean(srv && srv.ok && srv.running);
    }
    return Boolean(wsClientImpl.connected);
  }

  function invalidateStatusCacheSafe() {
    if (typeof status.invalidateStatusCache === 'function') status.invalidateStatusCache();
  }

  async function buildAgInfoResponse() {
    const info = lsDaemonRegistry.getLsInfo();
    const conversationsDir = multiDispatch.defaultAgConversationsDir();
    if (!info.available) return { ...info, connected: false, conversationsDir };
    const p = await lsDaemonRegistry.ping();
    return { ...info, connected: p.ok, error: p.error || null, conversationsDir };
  }

  async function buildModelsLoadResponse(opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const m = store.loadModels();
    const isGptConn = await multiDispatch.resolveGptConnectedFlag(safeOpts.byom || null, status);
    const available = store.availableModels(m.models, { gptConnected: isGptConn });
    return { ...m, available };
  }

  async function buildAgConversationsResponse(customDir) {
    const defaultDir = multiDispatch.defaultAgConversationsDir();
    const targetDir =
      customDir && typeof customDir === 'string' && fs.existsSync(customDir) && fs.statSync(customDir).isDirectory()
        ? customDir
        : defaultDir;
    const items = swarm.listAgConversations(targetDir, swarm.DEFAULT_BRAIN_ROOT, 60);
    const info = lsDaemonRegistry.getLsInfo();
    if (info.available) {
      try {
        const lsRes = await lsDaemonRegistry.callLs('ListConversations', { pageSize: 40 });
        const lsList = Array.isArray(lsRes && lsRes.conversations) ? lsRes.conversations : [];
        const byId = new Map(items.map((it) => [it.convId, it]));
        for (const c of lsList) {
          const cid = c && typeof c.id === 'string' ? c.id : '';
          if (!swarm.isValidConvId(cid)) continue;
          const lsTitle = (c.annotations && c.annotations.title) || c.title || '';
          if (byId.has(cid)) {
            if (lsTitle && /^Chat\s+/i.test(byId.get(cid).title)) {
              byId.get(cid).title = String(lsTitle).slice(0, 68);
            }
          } else {
            items.unshift({
              convId: cid,
              title: String(lsTitle || `Chat ${cid.slice(0, 8)}`).slice(0, 68),
              updatedAt: c.updatedTime || c.createTime || null,
              isSwarm: false,
              isSubagent: false,
              memberCount: 0,
            });
          }
        }
      } catch {
        // ignore LS enrichment errors
      }
    }
    return { conversationsDir: targetDir, defaultConversationsDir: defaultDir, items };
  }

  handleIpc('app:snapshot', async (_e, opts = {}) => {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const force = Boolean(safeOpts.force);
    const settled = await Promise.allSettled([
      status.getAllStatus({ force }),
      buildAgInfoResponse(),
      buildModelsLoadResponse(safeOpts),
      buildNickCatalogResponse(),
      safeOpts.includeTasks
        ? Promise.resolve().then(() => store.loadTasks().map((t) => multiDispatch.healTaskConversationPath(t)))
        : Promise.resolve(undefined),
      safeOpts.includeConversations
        ? buildAgConversationsResponse(safeOpts.conversationsDir || null)
        : Promise.resolve(undefined),
    ]);
    const names = ['status', 'agInfo', 'models', 'nickCatalog', 'tasks', 'conversations'];
    const errors = {};
    const out = {};
    settled.forEach((entry, idx) => {
      const key = names[idx];
      if (entry.status === 'fulfilled') {
        if (entry.value !== undefined) out[key] = entry.value;
      } else {
        errors[key] = redactSafe(entry.reason && entry.reason.message ? entry.reason.message : String(entry.reason || 'Snapshot slice failed'));
      }
    });
    if (Object.keys(errors).length) out.errors = errors;
    return out;
  });

  handleIpc('status:all', (_e, opts = {}) => status.getAllStatus(opts && typeof opts === 'object' ? opts : {}));

  handleIpc('models:load', (_e, opts = {}) => buildModelsLoadResponse(opts));
  handleIpc('models:refreshPrompt', () => promptBuilder.buildRefreshModelsPrompt(store.FILES.models));
  handleIpc('models:refreshLive', async () => {
    const prev = store.loadModels();
    const p = await status.refreshModelsLive(store.FILES.models);
    const updated =
      p.capturedAt !== prev.capturedAt ||
      JSON.stringify(p.models || []) !== JSON.stringify(prev.models || []);
    return { ok: true, count: p.models.length, capturedAt: p.capturedAt, updated };
  });

  handleIpc('nicks:catalog', () => buildNickCatalogResponse());
  handleIpc('nicks:refreshQuota', async (_e, idOrObj) => {
    const rawId =
      typeof idOrObj === 'string'
        ? idOrObj
        : idOrObj && typeof idOrObj === 'object' && typeof idOrObj.id === 'string'
        ? idOrObj.id
        : '';
    const nickId = rawId.trim();
    let refreshError = null;
    try {
      let nick = null;
      if (nickId) {
        const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
        const catalog = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
        nick = catalog.find((n) => planner.nickMatchesId(n, nickId)) || saved.find((n) => n && n.id === nickId) || null;
      }

      if (nick && nick.authMode === 'ag-adc' && nick.profileDir && nick.gcpProject) {
        const safeProfileDir =
          typeof store.verifySafeNickPath === 'function'
            ? store.verifySafeNickPath(path.resolve(store.DATA_DIR, 'nicks'), nick.profileDir)
            : nick.profileDir;
        const qRes = await status.getAgyQuota({
          CLOUDSDK_CONFIG: safeProfileDir,
          AGY_ADC_AUTH: 'true',
          GOOGLE_CLOUD_QUOTA_PROJECT: nick.gcpProject,
        });
        if (qRes && qRes.ok === false) {
          throw new Error(qRes.error || 'Không lấy được hạn mức Google Cloud ADC');
        }
      } else if (nick && nick.cockpitAccountId && hasCockpitAutomationAuth()) {
        const isGpt =
          nick.provider === 'gpt' ||
          nick.provider === 'codex' ||
          nick.authMode === 'codex-default' ||
          nick.authMode === 'codex-home';
        await wsClientImpl.sendAutomation({
          operation: 'quota',
          platform: isGpt ? 'codex' : 'antigravity',
          accountId: nick.cockpitAccountId,
          refresh: true,
        });
        if (!isGpt && typeof status.refreshModelsLive === 'function') {
          await status.refreshModelsLive(store.FILES.models).catch(() => {});
        }
      } else if (nick && (nick.authMode === 'codex-default' || nick.authMode === 'codex-home' || nick.provider === 'gpt')) {
        const cxRes = await status.getCodexStatus();
        if (cxRes && cxRes.ok === false) {
          throw new Error(cxRes.error || cxRes.login || 'Không kiểm tra được trạng thái GPT · Codex');
        }
      } else {
        if (!nickId && hasCockpitAutomationAuth()) {
          await wsClientImpl
            .sendAutomation({ operation: 'quota', platform: 'antigravity', refresh: true })
            .catch(() => {});
        }
        if (typeof status.refreshModelsLive === 'function') {
          await status.refreshModelsLive(store.FILES.models);
        }
      }
    } catch (err) {
      const rawMsg = (err && err.message) || String(err || 'Lỗi khi làm mới hạn mức');
      refreshError = redactSafe(rawMsg);
    }

    const catalogRes = await buildNickCatalogResponse();
    emitBusEvent('nick:updated', {
      nickId: nickId || null,
      refreshedAt: new Date().toISOString(),
      ok: !refreshError,
    });
    return {
      ok: !refreshError,
      refreshError: refreshError || null,
      refreshedAt: new Date().toISOString(),
      ...catalogRes,
    };
  });

  handleIpc('nicks:save', async (_e, nickInput) => {
    if (!nickInput || typeof nickInput !== 'object') throw new Error('Dữ liệu nick không hợp lệ');
    if (nickInput.authMode === 'byom-api' || nickInput.authMode === 'byom-chatgpt') {
      throw new Error('Chế độ BYOM đã được gỡ bỏ; hãy dùng hồ sơ Antigravity hoặc GPT · Codex chính thức.');
    }
    const id = ensureSafeNickId(nickInput);
    const payload = { ...nickInput, id };
    delete payload.profileDir;
    if (payload.authMode === 'codex-home' || payload.authMode === 'ag-adc' || payload.authMode === 'ag-profile') {
      payload.profileDir = createIsolatedNickProfileDir(id);
    }
    delete payload.apiKey;
    delete payload.token;
    delete payload.password;
    if (typeof store.upsertNick === 'function') store.upsertNick(payload);
    invalidateStatusCacheSafe();
    if (typeof status.refreshModelsLive === 'function') {
      await status.refreshModelsLive(store.FILES.models).catch(() => {});
    }
    const res = await buildNickCatalogResponse();
    emitBusEvent('nick:updated', { nickId: id });
    return res;
  });

  handleIpc('nicks:delete', async (_e, id) => {
    if (typeof store.deleteNick === 'function') store.deleteNick(id);
    invalidateStatusCacheSafe();
    const res = await buildNickCatalogResponse();
    emitBusEvent('nick:updated', { nickId: id || null, deleted: true });
    return res;
  });

  handleIpc('nicks:login', (_e, idOrObj) =>
    withPoolLock(async () => {
      let { nick } = await resolveNickRecord(idOrObj);
      if (nick.authMode === 'ag-profile' || nick.authMode === 'codex-home') {
        const safeId = ensureSafeNickId(nick);
        nick = { ...nick, id: safeId, profileDir: createIsolatedNickProfileDir(safeId) };
      }
      const r = await surfaceLauncher.loginNick(nick);
      invalidateStatusCacheSafe();
      return { ok: Boolean(r && r.ok), hint: (r && r.hint) || '' };
    })
  );

  handleIpc('nicks:activate', (_e, idOrObj) =>
    withPoolLock(async () => {
      let { nick } = await resolveNickRecord(idOrObj);

      if (
        nick.cockpitAccountId &&
        nick.provider === 'antigravity' &&
        !nick.isCurrent &&
        cockpit &&
        typeof cockpit.switchCockpitAccount === 'function'
      ) {
        await cockpit.switchCockpitAccount(nick.cockpitAccountId);
        invalidateStatusCacheSafe();
        if (typeof lsDaemonRegistry.invalidateDaemonCache === 'function') lsDaemonRegistry.invalidateDaemonCache();
        if (typeof status.refreshModelsLive === 'function') {
          await status.refreshModelsLive(store.FILES.models).catch(() => {});
        }
        const catRes = await buildNickCatalogResponse();
        emitBusEvent('nick:updated', { nickId: nick.id, switchedTo: nick.email || nick.label || nick.id });
        return {
          ok: true,
          switchedTo: nick.email || nick.label || nick.id,
          hint: 'Đã kích hoạt tài khoản trên Antigravity qua Cockpit Tools!',
          ...catRes,
        };
      }

      if (
        (nick.authMode === 'codex-home' || nick.provider === 'gpt' || nick.provider === 'codex') &&
        !nick.isCurrent &&
        cockpit &&
        typeof cockpit.switchCodexAuthFromProfile === 'function'
      ) {
        const safeId = ensureSafeNickId(nick);
        const safeProfileDir = createIsolatedNickProfileDir(safeId);
        if (fs.existsSync(path.join(safeProfileDir, 'auth.json'))) {
          await cockpit.switchCodexAuthFromProfile(safeProfileDir);
          invalidateStatusCacheSafe();
          const catRes = await buildNickCatalogResponse();
          emitBusEvent('nick:updated', { nickId: nick.id, switchedTo: nick.email || nick.label || nick.id });
          return {
            ok: true,
            switchedTo: nick.email || nick.label || nick.id,
            hint: 'Đã kích hoạt tài khoản GPT · Codex sang phiên mặc định (~/.codex)!',
            ...catRes,
          };
        }
      }

      if (nick.isCurrent) {
        try {
          await surfaceLauncher.openNickWindow(nick);
        } catch {
          // ignore if app binary is absent
        }
        return {
          ok: true,
          alreadyCurrent: true,
          switchedTo: nick.email || nick.label || nick.id,
          hint: `Tài khoản ${nick.email || nick.label || nick.id} đang kích hoạt sẵn.`,
          ...(await buildNickCatalogResponse()),
        };
      }

      if (nick.authMode === 'ag-profile' || nick.authMode === 'codex-home' || /^ag-ck-[a-z0-9_-]{1,34}$/i.test(nick.id)) {
        const safeId = ensureSafeNickId(nick);
        nick = { ...nick, id: safeId, profileDir: createIsolatedNickProfileDir(safeId) };
      }
      const openRes = await surfaceLauncher.openNickWindow(nick);
      invalidateStatusCacheSafe();
      return {
        ok: Boolean(openRes && openRes.ok !== false),
        switchedTo: nick.email || nick.label || nick.id,
        hint: (openRes && openRes.hint) || 'Đã mở cửa sổ ứng dụng cho tài khoản.',
        ...(await buildNickCatalogResponse()),
      };
    })
  );

  handleIpc('nicks:open', (_e, idOrObj) =>
    withPoolLock(async () => {
      let { nick } = await resolveNickRecord(idOrObj);
      if (
        nick.authMode === 'ag-profile' ||
        nick.authMode === 'codex-home' ||
        (!nick.isCurrent && /^ag-ck-[a-z0-9_-]{1,34}$/i.test(String(nick.id || '')))
      ) {
        const safeId = ensureSafeNickId(nick);
        nick = { ...nick, id: safeId, profileDir: createIsolatedNickProfileDir(safeId) };
      }
      const r = await surfaceLauncher.openNickWindow(nick);
      invalidateStatusCacheSafe();
      return {
        ok: Boolean(r && r.ok !== false),
        mode: (r && r.mode) || null,
        hint: (r && r.hint) || 'Đã mở cửa sổ ứng dụng.',
      };
    })
  );

  handleIpc('tasks:list', () => store.loadTasks().map((t) => multiDispatch.healTaskConversationPath(t)));
  handleIpc('tasks:save', (_e, rawT) =>
    withPoolLock(async () => {
      const cleanDto = sanitizeTaskDtoFromRenderer(rawT);
      const t = multiDispatch.healTaskConversationPath(cleanDto);
      const existing = t.id ? store.loadTasks().find((item) => item && item.id === t.id) : null;
      const toSave = existing
        ? {
            ...t,
            ...(existing.primarySession ? { primarySession: existing.primarySession } : {}),
            ...(Array.isArray(existing.secondarySessions) ? { secondarySessions: existing.secondarySessions } : {}),
            ...(Number.isInteger(existing.runVersion) ? { runVersion: existing.runVersion } : {}),
            ...(typeof existing.runStartedAt === 'string' ? { runStartedAt: existing.runStartedAt } : {}),
          }
        : t;
      const saved = store.upsertTask(toSave);
      if (saved && saved.status !== 'running') {
        activePoolLocks.delete(saved.id);
      }
      if (existing) {
        const merged = {
          ...saved,
          ...(existing.primarySession ? { primarySession: existing.primarySession } : {}),
          ...(Array.isArray(existing.secondarySessions) ? { secondarySessions: existing.secondarySessions } : {}),
          ...(Number.isInteger(existing.runVersion) ? { runVersion: existing.runVersion } : {}),
          ...(typeof existing.runStartedAt === 'string' ? { runStartedAt: existing.runStartedAt } : {}),
        };
        if (
          (merged.primarySession && !saved.primarySession) ||
          (merged.secondarySessions && !Array.isArray(saved.secondarySessions)) ||
          (merged.runVersion !== undefined && saved.runVersion !== merged.runVersion)
        ) {
          const all = store.loadTasks();
          const idx = all.findIndex((item) => item && item.id === saved.id);
          if (idx >= 0) {
            all[idx] = { ...all[idx], ...merged };
            store.saveTasks(all);
          }
        }
        syncOfficeAgentsSafe();
        return merged;
      }
      syncOfficeAgentsSafe();
      return saved;
    })
  );
  handleIpc('tasks:delete', (_e, id) =>
    withPoolLock(async () => {
      if (typeof id !== 'string' || !id.trim() || id.length > 80) {
        throw new Error('Task ID không hợp lệ');
      }
      activePoolLocks.delete(id);
      const removed = store.deleteTask(id);
      syncOfficeAgentsSafe();
      return removed;
    })
  );
  handleIpc('tasks:validate', async (_e, rawT) => {
    const t = multiDispatch.healTaskConversationPath(sanitizeTaskDtoFromRenderer(rawT));
    const m = store.loadModels();
    const isGptConn = await multiDispatch.resolveGptConnectedFlag(null, status);
    const ids = new Set(store.availableModels(m.models, { gptConnected: isGptConn }).map((x) => x.id));
    const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
    const nicks = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : null;
    return store.validateTask(store.normalizeTask(t), ids, nicks);
  });
  handleIpc('tasks:prompt', async (_e, rawT) => {
    const healed = multiDispatch.healTaskConversationPath(sanitizeTaskDtoFromRenderer(rawT, { allowMissing: true }));
    const norm = store.normalizeTask(healed);
    const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
    const nicks = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
    const nickMap = planner.buildNickLookupMap(nicks);
    if (!norm.title) norm.title = norm.goal ? norm.goal.slice(0, 48) : 'Việc mới';
    if (!norm.project) norm.project = multiDispatch.defaultAgConversationsDir();
    const rawAgents = norm.agents.length
      ? norm.agents
      : [{ name: 'agent-1', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: norm.goal || 'Thực hiện yêu cầu' }];
    norm.agents = rawAgents.map((a, idx) => {
      const nick = a.nickId ? planner.findNick(nickMap, a.nickId) : null;
      const fallbackModel =
        a.model ||
        (nick && Array.isArray(nick.availableModels) && nick.availableModels[0] && nick.availableModels[0].id) ||
        (nick && Array.isArray(nick.models) && nick.models[0] && nick.models[0].id) ||
        'gemini-4-hydrogen-high';
      return {
        ...a,
        name: a.name || `agent-${idx + 1}`,
        model: fallbackModel,
        mission: a.mission || norm.goal || 'Thực hiện phần việc được phân công',
      };
    });
    return promptBuilder.buildTaskPrompt(norm, store.FILES.models, nicks);
  });
  handleIpc('tasks:secondaryAgPrompt', async (_e, rawT, targetNickId) => {
    const healed = multiDispatch.healTaskConversationPath(sanitizeTaskDtoFromRenderer(rawT, { allowMissing: true }));
    const norm = store.normalizeTask(healed);
    if (!norm.title) norm.title = norm.goal ? norm.goal.slice(0, 48) : 'Việc mới';
    if (!norm.project) norm.project = multiDispatch.defaultAgConversationsDir();
    const saved = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
    const nicks = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(saved) : [];
    const cleanTargetId = typeof targetNickId === 'string' && targetNickId.trim() ? targetNickId.trim() : null;
    return promptBuilder.buildSecondaryAgPrompt(norm, store.FILES.models, nicks, cleanTargetId);
  });
  handleIpc('tasks:prepareDispatch', (_e, rawT) =>
    withPoolLock(async () => {
      const normalized = store.normalizeTask(
        multiDispatch.healTaskConversationPath(sanitizeTaskDtoFromRenderer(rawT, { allowMissing: true }))
      );
      if (!normalized.project) normalized.project = multiDispatch.defaultAgConversationsDir();
      const savedNicksSync = typeof store.loadNicks === 'function' ? store.loadNicks() : [];
      pruneStalePoolLocks(store.loadTasks());
      const m = store.loadModels();
      const isGptConn = await multiDispatch.resolveGptConnectedFlag(null, status);
      const ids = new Set(store.availableModels(m.models, { gptConnected: isGptConn }).map((x) => x.id));
      let nicks = typeof status.resolveNickCatalog === 'function' ? await status.resolveNickCatalog(savedNicksSync) : null;
      let dispatchTask = planner.cloneTaskForDispatch(normalized);
      if (nicks) {
        const sw = await multiDispatch.autoSwitchCockpitNickForTask(normalized, nicks);
        nicks = sw.nicks;
        dispatchTask = sw.dispatchTask || dispatchTask;
      }
      const v = store.validateTask(dispatchTask, ids, nicks);
      if (!v.ok) throw new Error(v.errors.join(' '));
      return {
        ok: true,
        prompt: promptBuilder.buildTaskPrompt(dispatchTask, store.FILES.models, nicks),
      };
    })
  );
  handleIpc('ag:dispatchChat', (_e, rawInput) =>
    withPoolLock(async () => {
      if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
        throw new Error('Payload giao việc không hợp lệ.');
      }
      const isWrapped = rawInput.task && typeof rawInput.task === 'object' && !Array.isArray(rawInput.task);
      const baseRawTask = isWrapped ? { ...rawInput.task } : { ...rawInput };
      if (isWrapped) {
        if (rawInput.chatMode !== undefined) baseRawTask.chatMode = rawInput.chatMode;
        if (rawInput.conversationId !== undefined) baseRawTask.conversationId = rawInput.conversationId;
      }
      const cleanTask = sanitizeTaskDtoFromRenderer(baseRawTask);
      const existing = cleanTask.id ? store.loadTasks().find((item) => item && item.id === cleanTask.id) : null;
      const mergedTask = existing
        ? {
            ...cleanTask,
            ...(existing.primarySession ? { primarySession: existing.primarySession } : {}),
            ...(Array.isArray(existing.secondarySessions) ? { secondarySessions: existing.secondarySessions } : {}),
            ...(Number.isInteger(existing.runVersion) ? { runVersion: existing.runVersion } : {}),
            ...(typeof existing.runStartedAt === 'string' ? { runStartedAt: existing.runStartedAt } : {}),
          }
        : cleanTask;

      const declaredOptions = {};
      if (typeof rawInput.autoActivateCockpit === 'boolean') declaredOptions.autoActivateCockpit = rawInput.autoActivateCockpit;
      if (typeof rawInput.autoLaunchSecondary === 'boolean') declaredOptions.autoLaunchSecondary = rawInput.autoLaunchSecondary;
      if (typeof rawInput.focusAgApp === 'boolean') declaredOptions.focusAgApp = rawInput.focusAgApp;
      if (rawInput.retryUnconfirmed === true) declaredOptions.retryUnconfirmed = true;
      if (rawInput.forceResendAll === true) declaredOptions.forceResendAll = true;

      const normalizedInput = { task: mergedTask, ...declaredOptions };
      const dispatchRes = await multiDispatch.dispatchChatCore(normalizedInput, {
        clipboard: {
          writeText: (str) => {
            if (typeof ctx.onClipboardWrite === 'function') ctx.onClipboardWrite(str);
            clipboard.writeText(str);
          },
        },
      });
      syncOfficeAgentsSafe();
      return dispatchRes;
    })
  );

  handleIpc('project:choose', async (_e, current) => {
    const startDir =
      current && typeof current === 'string' && fs.existsSync(current) ? current : multiDispatch.defaultAgConversationsDir();
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'], defaultPath: startDir });
    return r.canceled ? null : r.filePaths[0] || null;
  });
  handleIpc('ag:pickConversation', async (_e, currentDir) => {
    const startDir =
      currentDir && typeof currentDir === 'string' && fs.existsSync(currentDir)
        ? currentDir
        : multiDispatch.defaultAgConversationsDir();
    const r = await dialog.showOpenDialog({
      title: 'Chọn file chat hiện có trong Antigravity conversations',
      defaultPath: startDir,
      properties: ['openFile'],
      filters: [{ name: 'Antigravity Conversations', extensions: ['db', 'pb'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const parsed = swarm.extractConvIdFromPath(r.filePaths[0]);
    if (!parsed) return null;
    return { project: parsed.dir, conversationId: parsed.convId };
  });

  handleIpc('clipboard:write', (_e, text) => {
    const str = String(text ?? '');
    if (typeof ctx.onClipboardWrite === 'function') ctx.onClipboardWrite(str);
    if (str.length === 0) clipboard.clear();
    else clipboard.writeText(str);
    return { ok: true, length: str.length };
  });

  handleIpc('ag:info', () => buildAgInfoResponse());
  handleIpc('ag:conversations', (_e, customDir) => buildAgConversationsResponse(customDir));
  handleIpc('ag:create', (_e, args) => lsDaemonRegistry.createConversation(args));
  handleIpc('ag:runState', (_e, id) => lsDaemonRegistry.getRunState(id));

  handleIpc('swarm:board', (_e, convId, since) => swarm.readBoard(swarm.DEFAULT_BRAIN_ROOT, convId, since || 0));
  handleIpc('swarm:transcript', (_e, convId, limit) => swarm.readTranscriptTail(swarm.DEFAULT_BRAIN_ROOT, convId, limit || 28));
  handleIpc('swarm:members', (_e, convId) => swarm.readMembers(swarm.DEFAULT_BRAIN_ROOT, convId));
  handleIpc('swarm:sessions', () => swarm.listSwarmSessions());

  handleIpc('acct:loginChatGPT', () => surfaceLauncher.loginChatGPT());
  handleIpc('acct:loginCodex', () => {
    invalidateStatusCacheSafe();
    return surfaceLauncher.loginCodex();
  });
  handleIpc('acct:openAgIde', (_e, rawArg) => {
    invalidateStatusCacheSafe();
    const projectDir =
      typeof rawArg === 'string'
        ? rawArg
        : rawArg && typeof rawArg === 'object' && typeof rawArg.projectDir === 'string'
        ? rawArg.projectDir
        : undefined;
    const newWindow = Boolean(rawArg && typeof rawArg === 'object' && rawArg.newWindow === true);
    return surfaceLauncher.openAgIde({ projectDir, newWindow });
  });
  handleIpc('acct:openAgAgent', (_e, rawArg) => {
    invalidateStatusCacheSafe();
    const newWindow = Boolean(rawArg && typeof rawArg === 'object' && rawArg.newWindow === true);
    return surfaceLauncher.openAgentApp({ newWindow });
  });
  handleIpc('acct:openAgCli', (_e, rawArg) => {
    invalidateStatusCacheSafe();
    const projectDir =
      typeof rawArg === 'string'
        ? rawArg
        : rawArg && typeof rawArg === 'object' && typeof rawArg.projectDir === 'string'
        ? rawArg.projectDir
        : undefined;
    return surfaceLauncher.openAgCli({ projectDir });
  });
  handleIpc('acct:openAntigravity', () => surfaceLauncher.openAgentApp());
  handleIpc('acct:openCockpit', () => surfaceLauncher.openCockpitTools());
  handleIpc('acct:verifyWeb', (_e, idOrObj) =>
    withPoolLock(async () => {
      const rawId =
        typeof idOrObj === 'string'
          ? idOrObj
          : idOrObj && typeof idOrObj === 'object' && typeof idOrObj.id === 'string'
          ? idOrObj.id
          : '';
      const nickId = rawId.trim();
      let nick = null;
      if (nickId) {
        const resolved = await resolveNickRecord(nickId).catch(() => null);
        nick = resolved ? resolved.nick : null;
        if (nick && nick.authMode === 'ag-profile') {
          const safeId = ensureSafeNickId(nick);
          nick = { ...nick, id: safeId, profileDir: createIsolatedNickProfileDir(safeId) };
        }
      }
      invalidateStatusCacheSafe();
      return surfaceLauncher.verifyNickWeb(nick);
    })
  );
  handleIpc('acct:openAiStudioKeyPage', () => shell.openExternal('https://aistudio.google.com/apikey'));
  handleIpc('acct:chatgptAction', (_e, action, id) =>
    withPoolLock(async () => surfaceLauncher.chatgptAction(action, id))
  );
  handleIpc('acct:addProvider', (_e, args) => surfaceLauncher.addApiProvider(args));
  handleIpc('acct:presets', () => surfaceLauncher.PRESETS);
  handleIpc('acct:loginGitHub', () => {
    invalidateStatusCacheSafe();
    return surfaceLauncher.loginGitHub();
  });
  handleIpc('acct:surfaceLogin', (_e, provider, surface, info) => {
    invalidateStatusCacheSafe();
    return surfaceLauncher.surfaceLogin(provider, surface, info);
  });

  handleIpc('office:status', async () => {
    const st = await office.status(ctx.officeFloor());
    const syncRes =
      syncOfficeAgentsSafe() ||
      (officeBridge && typeof officeBridge.getStatus === 'function' ? officeBridge.getStatus() : null);
    return {
      ...st,
      mouseMode: ctx.officeMouseMode(),
      lowLag: ctx.officeLowLag(),
      activeAgents: Number(syncRes && syncRes.activeCount) || 0,
      bridgedTotal: Number(syncRes && syncRes.totalCount) || 0,
    };
  });
  handleIpc('office:setMouseMode', async (_e, mode) => {
    const next = mode === 'fps' ? 'fps' : 'drag';
    ctx.saveSettings({ officeMouseMode: next });
    const view = getOfficeView();
    if (view && view.webContents && !(typeof view.webContents.isDestroyed === 'function' && view.webContents.isDestroyed())) {
      if (ctx.isOfficeOrigin(view.webContents.getURL())) {
        await view.webContents
          .executeJavaScript(`window.__agySetOfficeMouseMode && window.__agySetOfficeMouseMode(${JSON.stringify(next)});`)
          .catch(() => {});
      }
    }
    return { ok: true, mouseMode: next };
  });
  handleIpc('office:setLowLag', async (_e, enabled) => {
    const next = Boolean(enabled);
    ctx.saveSettings({ officeLowLag: next });
    const view = getOfficeView();
    if (view && view.webContents && !(typeof view.webContents.isDestroyed === 'function' && view.webContents.isDestroyed())) {
      if (ctx.isOfficeOrigin(view.webContents.getURL())) {
        await view.webContents
          .executeJavaScript(`window.__agySetOfficeLowLag && window.__agySetOfficeLowLag(${JSON.stringify(next)});`)
          .catch(() => {});
      }
    }
    return { ok: true, lowLag: next };
  });
  handleIpc('office:start', async () => {
    const r = await office.start(ctx.officeFloor(), ctx.loadSettings().officeAgent || 'codex');
    const view = getOfficeView();
    if (view) view.webContents.loadURL(office.URL);
    syncOfficeAgentsSafe();
    return r;
  });
  handleIpc('office:stop', () => office.stop());
  handleIpc('office:show', (_e, bounds) => ctx.showOffice(bounds));
  handleIpc('office:hide', () => ctx.hideOffice());
  handleIpc('office:reload', () => {
    const view = getOfficeView();
    if (view) view.webContents.loadURL(office.URL);
    syncOfficeAgentsSafe();
    return true;
  });
  handleIpc('office:openExternal', () => shell.openExternal(office.URL));
  handleIpc('office:copyPassword', () => {
    const pw = office.readPassword(ctx.officeFloor());
    if (pw) clipboard.writeText(pw);
    return Boolean(pw);
  });
  handleIpc('office:chooseFloor', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'], defaultPath: ctx.officeFloor() });
    if (r.canceled || !r.filePaths[0]) return null;
    ctx.saveSettings({ officeFloor: r.filePaths[0] });
    return r.filePaths[0];
  });

  if (liveOverlay) {
    handleIpc('overlay:status', () => liveOverlay.status());
    handleIpc('overlay:toggle', (_e, forceEnable) => {
      const st = liveOverlay.toggle(typeof forceEnable === 'boolean' ? forceEnable : undefined);
      ctx.saveSettings({ liveOverlayEnabled: st.enabled });
      return st;
    });
  }

  return () => {
    while (busUnsubscribers.length) {
      const unsub = busUnsubscribers.pop();
      try {
        unsub();
      } catch {
        // ignore
      }
    }
  };
}

module.exports = {
  isTrustedIpcEvent,
  registerIpc,
};
