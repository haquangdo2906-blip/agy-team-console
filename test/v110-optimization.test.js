'use strict';

const test = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');

if (!process.env.AGY_TEAM_DATA) {
  process.env.AGY_TEAM_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-team-v110-test-'));
}

const status = require('../src/lib/status');
const { registerIpc } = require('../src/ipc/register-ipc');

function createHarnessPathMock(rendererPath) {
  const handlers = new Map();
  const mainFrame = { url: pathToFileURL(rendererPath).href };
  const win = {
    isDestroyed: () => false,
    webContents: {
      mainFrame,
      isDestroyed: () => false,
      send: () => {},
    },
  };
  const ipcMain = {
    handle(ch, fn) {
      handlers.set(ch, fn);
    },
  };
  const bus = new EventEmitter();
  const dispose = registerIpc({
    ipcMain,
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    clipboard: { writeText: () => {}, clear: () => {} },
    shell: { openExternal: () => {} },
    getMainWin: () => win,
    eventBus: { bus },
    expectedRendererPath: path.resolve(rendererPath).toLowerCase(),
  });
  return {
    handlers,
    dispose,
    win,
    callWithEvent: (channel, ev, ...args) => handlers.get(channel)(ev, ...args),
    callTrusted: (channel, ...args) =>
      handlers.get(channel)({ sender: win.webContents, senderFrame: mainFrame }, ...args),
  };
}

function createRendererVmHarness(bridgeOverrides = {}) {
  class MockNode {}
  class MockTextNode extends MockNode {
    constructor(t) { super(); this.nodeValue = String(t ?? ''); }
    get textContent() { return this.nodeValue; }
    set textContent(v) { this.nodeValue = String(v ?? ''); }
  }
  class MockClassList {
    constructor(el) { this.el = el; }
    _set() { return new Set(String(this.el.className || '').split(/\s+/).filter(Boolean)); }
    add(...t) { const s = this._set(); t.filter(Boolean).forEach((x) => s.add(x)); this.el.className = [...s].join(' '); }
    remove(...t) { const s = this._set(); t.forEach((x) => s.delete(x)); this.el.className = [...s].join(' '); }
    contains(t) { return this._set().has(t); }
    toggle(t, force) { const has = this.contains(t); const on = force === undefined ? !has : Boolean(force); if (on) this.add(t); else this.remove(t); return on; }
  }
  class MockElement extends MockNode {
    constructor(tag, docRef) {
      super();
      this.tagName = String(tag || 'div').toUpperCase();
      this.docRef = docRef;
      this.id = ''; this.className = ''; this.hidden = false; this.disabled = false;
      this.value = ''; this.checked = false; this.title = ''; this.open = false;
      this.attributes = {}; this.dataset = {}; this.style = { setProperty() {} };
      this.children = []; this.listeners = {}; this.classList = new MockClassList(this);
    }
    setAttribute(k, v) {
      const s = String(v ?? ''); this.attributes[k] = s;
      if (k === 'id') this.id = s;
      else if (k === 'class') this.className = s;
      else if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = s;
    }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; }
    addEventListener(t, fn) { if (!this.listeners[t]) this.listeners[t] = []; this.listeners[t].push(fn); }
    click() {
      const ev = { target: this, currentTarget: this, stopPropagation() {}, preventDefault() {} };
      (this.listeners.click || []).forEach((fn) => fn(ev));
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n == null) continue;
        if (n instanceof MockDocumentFragment) this.children.push(...n.children);
        else if (n instanceof MockNode) this.children.push(n);
        else this.children.push(new MockTextNode(String(n)));
      }
    }
    appendChild(n) { this.append(n); return n; }
    replaceChildren(...n) { this.children = []; this.append(...n); }
    get textContent() { return this.children.map((c) => c.textContent || '').join(''); }
    set textContent(v) { this.children = v == null || v === '' ? [] : [new MockTextNode(String(v))]; }
    focus() { if (this.docRef) this.docRef.activeElement = this; }
    scrollIntoView() {}
    contains(o) { return this === o || this.children.some((c) => c instanceof MockElement && c.contains(o)); }
    closest() { return null; }
    getClientRects() { return this.hidden ? [] : [{ width: 100, height: 100 }]; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 240, height: 240 }; }
    querySelectorAll(sel) {
      const out = [];
      const matchPart = (el, part) => {
        const clean = part.replace(':not([hidden])', '');
        const requireVisible = part.includes(':not([hidden])');
        if (requireVisible && el.hidden) return false;
        if (clean.startsWith('#')) return el.id === clean.slice(1);
        if (clean.startsWith('.')) return clean.split('.').filter(Boolean).every((c) => el.classList.contains(c));
        const am = clean.match(/^\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
        if (am) { const g = el.getAttribute(am[1]); return g !== null && (am[2] === undefined || g === am[2]); }
        return el.tagName === clean.toUpperCase();
      };
      const parts = sel.trim().split(/\s+/);
      const visit = (node) => {
        for (const c of node.children || []) {
          if (c instanceof MockElement) {
            if (parts.length === 1) {
              if (matchPart(c, parts[0])) out.push(c);
            } else if (matchPart(c, parts[parts.length - 1])) {
              // check ancestor chain
              out.push(c);
            }
            visit(c);
          }
        }
      };
      visit(this);
      if (parts.length > 1) {
        return out.filter((el) => {
          const allMatched = (ancestor, idx) => {
            if (idx < 0) return true;
            for (const ch of ancestor.children || []) {
              if (ch instanceof MockElement && ch.contains(el)) {
                if (matchPart(ch, parts[idx])) return idx === 0 || true;
              }
            }
            return false;
          };
          return parts.length === 2 ? this.querySelectorAll(parts[0]).some((anc) => anc.contains(el)) : true;
        });
      }
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  class MockDocumentFragment extends MockNode {
    constructor() { super(); this.children = []; }
    append(...nodes) { for (const n of nodes) if (n != null) this.children.push(n instanceof MockNode ? n : new MockTextNode(String(n))); }
  }
  class MockCSSStyleSheet { constructor() { this.cssText = ''; } replaceSync(t) { this.cssText = String(t ?? ''); } }

  const docListeners = new Map();
  const root = new MockElement('body', null);
  const doc = {
    documentElement: new MockElement('html', null), body: root, activeElement: root, adoptedStyleSheets: [], hidden: false,
    createElement: (t) => new MockElement(t, doc), createElementNS: (_ns, t) => new MockElement(t, doc),
    createTextNode: (t) => new MockTextNode(t), createDocumentFragment: () => new MockDocumentFragment(),
    getElementById: (id) => root.querySelector(`#${id}`), querySelector: (s) => root.querySelector(s),
    querySelectorAll: (s) => root.querySelectorAll(s),
    addEventListener: (type, fn) => { if (!docListeners.has(type)) docListeners.set(type, []); docListeners.get(type).push(fn); },
  };
  root.docRef = doc;
  const htmlPath = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const idMatches = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  for (const id of new Set(idMatches)) {
    const tag = id.includes('search') || id === 'd-project' || id === 'd-title' || id === 'd-tile-scale' || id === 'd-codex'
      ? 'input'
      : id === 'd-goal'
      ? 'textarea'
      : id === 'd-link' || id === 'ck-sort'
      ? 'select'
      : id === 'd-proj-details'
      ? 'details'
      : id === 'ck-btn-add-nick' || id === 'btn-close-parallel'
      ? 'button'
      : 'div';
    const el = new MockElement(tag, doc);
    el.setAttribute('id', id);
    if (id === 'drawer-backdrop' || id === 'drawer' || id === 'theme-pop' || id === 'd-dual-ag-notice' || id === 'd-copy-ag2' || id === 'parallel-setup-block') {
      el.hidden = true;
    }
    root.append(el);
  }
  const parallelBlock = root.querySelector('#parallel-setup-block');
  if (parallelBlock) {
    const nfFields = new MockElement('div', doc);
    nfFields.setAttribute('class', 'nick-fields');
    const nfInput = new MockElement('input', doc);
    nfInput.setAttribute('id', 'nf-agprofile-label-nested');
    nfFields.append(nfInput);
    parallelBlock.append(nfFields);
  }
  const boardCanvas = root.querySelector('#board-canvas');
  for (const st of ['todo', 'running', 'done']) {
    const col = new MockElement('div', doc); col.setAttribute('class', 'col'); col.setAttribute('data-status', st);
    const head = new MockElement('div', doc); head.setAttribute('class', 'col-head'); head.setAttribute('data-col-toggle', st);
    const cnt = new MockElement('span', doc); cnt.setAttribute('class', 'count'); head.append(cnt);
    const body = new MockElement('div', doc); body.setAttribute('class', 'col-body');
    col.append(head, body); boardCanvas.append(col);
  }

  let stateListener = null;
  const timers = new Map();
  let nextTimerId = 1;
  const bridge = {
    appSnapshot: async () => ({
      status: { surfaces: { antigravity: { ide: true, agent: true, cli: true }, codex: { cli: true }, github: { cli: true, ide: false } }, codex: { loggedIn: true }, gh: { loggedIn: true, account: 'dev' }, codexMcp: { ok: true, toolCount: 2 } },
      agInfo: { connected: true, conversationsDir: '/tmp/conversations' },
      models: { models: [], available: [], capturedAt: '2026-12-05T10:00:00Z' },
      nickCatalog: {
        nicks: [{
          id: 'ag-ck-1', label: 'Lead Alpha', email: 'alpha@example.com', provider: 'antigravity', authMode: 'ag-default',
          cockpitAccountId: 'ck-alpha-01', accountKey: 'ck:ag:demo-alpha', planTier: 'ULTRA', isCurrent: true,
          cockpitReady: true, loggedIn: true, canPin: true,
          models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon', quotaPercent: 92 }],
          availableModels: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon', quotaPercent: 92 }],
        }],
        availableNickModels: [],
      },
      tasks: [],
      conversations: { defaultConversationsDir: '/tmp/conversations', items: [] },
    }),
    refreshModelsLive: async () => ({ ok: true, count: 0, updated: false }),
    validateTask: async () => ({ ok: true, errors: [] }),
    saveTask: async (t) => ({ ...t, id: t.id || 't-saved' }),
    nickCatalog: async () => ({ nicks: [], availableNickModels: [] }),
    agConversations: async () => ({ defaultConversationsDir: '/tmp/conversations', items: [] }),
    listTasks: async () => [],
    overlayStatus: async () => ({ enabled: false, visible: false }),
    onOverlayChanged: () => () => {},
    onStateEvent: (cb) => { stateListener = cb; return () => {}; },
    officeHide: () => {},
    ...bridgeOverrides,
  };
  const sandbox = {
    console, Node: MockNode, HTMLElement: MockElement, CSSStyleSheet: MockCSSStyleSheet, document: doc,
    localStorage: { _m: new Map(), getItem(k) { return this._m.get(k) || null; }, setItem(k, v) { this._m.set(k, String(v)); } },
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout: (fn) => { const id = nextTimerId++; if (typeof fn === 'function') timers.set(id, fn); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    setInterval: () => 1,
    clearInterval: () => {},
  };
  sandbox.window = { ...sandbox, innerWidth: 1280, innerHeight: 800, team: bridge, agy: bridge, api: bridge, addEventListener: () => {}, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }), confirm: () => true };
  sandbox.api = bridge;
  const rendererDir = path.join(__dirname, '..', 'src', 'renderer');
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)].map((m) => m[1]);
  const ctx = vm.createContext(sandbox);
  for (const rel of scripts) vm.runInContext(fs.readFileSync(path.join(rendererDir, rel), 'utf8'), ctx, { filename: rel });
  return {
    ctx,
    root,
    doc,
    emitStateEvent: (e) => stateListener && stateListener(e),
    triggerDocEvent: (type) => (docListeners.get(type) || []).forEach((fn) => fn()),
    flushTimers: () => {
      const entries = [...timers.entries()];
      timers.clear();
      for (const [, fn] of entries) fn();
    },
  };
}

test('v1.1.0 IPC: app:snapshot enforces each trust check independently and omits optional slices by default', async () => {
  const rendererHtml = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
  const h = createHarnessPathMock(rendererHtml);
  try {
    assert.ok(h.handlers.has('app:snapshot'));

    // 1. Wrong sender alone
    assert.throws(
      () => h.callWithEvent('app:snapshot', { sender: {}, senderFrame: h.win.webContents.mainFrame }, {}),
      /Unauthorized IPC sender/
    );
    // 2. Wrong senderFrame alone
    assert.throws(
      () => h.callWithEvent('app:snapshot', { sender: h.win.webContents, senderFrame: { url: h.win.webContents.mainFrame.url } }, {}),
      /Unauthorized IPC sender/
    );
    // 3. Untrusted file/https URL on mainFrame
    const origUrl = h.win.webContents.mainFrame.url;
    h.win.webContents.mainFrame.url = 'https://evil.example/index.html';
    assert.throws(
      () => h.callWithEvent('app:snapshot', { sender: h.win.webContents, senderFrame: h.win.webContents.mainFrame }, {}),
      /Unauthorized IPC sender/
    );
    h.win.webContents.mainFrame.url = origUrl;

    // 4. Default snapshot omits optional tasks/conversations; with flags includes them matching standalone channels
    const slim = await h.callTrusted('app:snapshot', {});
    assert.strictEqual('tasks' in slim, false, 'tasks omitted when includeTasks is false');
    assert.strictEqual('conversations' in slim, false, 'conversations omitted when includeConversations is false');
    assert.strictEqual(typeof slim.status.byomGateway.inSync, 'boolean', 'byomGateway retains v1.0 keys');

    const full = await h.callTrusted('app:snapshot', { includeTasks: true, includeConversations: true });
    const standaloneTasks = await h.callTrusted('tasks:list');
    assert.deepStrictEqual(full.tasks, standaloneTasks);
    assert.ok(full.status && full.agInfo && full.models && full.nickCatalog && Array.isArray(full.conversations.items));
  } finally {
    h.dispose();
  }
});

test('v1.1.0 status TTL cache coalesces calls, guards against stale in-flight write-back, and invalidates cleanly', async () => {
  status.invalidateStatusCache();
  const p1 = status.getAllStatus({ useCache: true });
  const p2 = status.getAllStatus({ useCache: true });
  assert.strictEqual(p1, p2, 'concurrent cacheable calls must share one in-flight promise');

  // Force invalidation mid-flight: p1 resolves but its stale timestamp must not pollute fresh cache
  status.invalidateStatusCache();
  const s1 = await p1;
  await new Promise((r) => setTimeout(r, 15));
  const sFresh = await status.getAllStatus({ useCache: true });
  assert.notStrictEqual(sFresh.checkedAt, s1.checkedAt, 'invalidated mid-flight probe must not serve stale cached response');

  const sCached = await status.getAllStatus({ useCache: true });
  assert.strictEqual(sCached.checkedAt, sFresh.checkedAt, 'subsequent call within TTL reuses cached snapshot');
});

test('v1.1.0 resilient boot, visibility deferral, task:progress merge, board buttons & aria-expanded accessibility', async () => {
  let listTasksCalls = 0;
  let forceSnapshotCalls = 0;
  let dispatchCalls = 0;

  let resolveBootSnapshot;
  let bootSnapshotCalls = 0;
  const h = createRendererVmHarness({
    appSnapshot: async (opts = {}) => {
      bootSnapshotCalls += 1;
      if (bootSnapshotCalls === 1) {
        return new Promise((r) => {
          resolveBootSnapshot = r;
        });
      }
      if (opts.force) forceSnapshotCalls += 1;
      return {
        status: { surfaces: { antigravity: { ide: true, agent: true, cli: true }, codex: { cli: true }, github: { cli: true, ide: false } }, codex: { loggedIn: true }, gh: { loggedIn: true, account: 'dev' }, codexMcp: { ok: true, toolCount: 2 } },
        agInfo: { connected: true, conversationsDir: '/tmp/conversations' },
        models: { models: [], available: [], capturedAt: '2026-12-05T10:05:00Z' },
        nickCatalog: {
          nicks: [{
            id: 'ag-ck-1', label: 'Lead Alpha', email: 'alpha@example.com', provider: 'antigravity', authMode: 'ag-default',
            cockpitAccountId: 'ck-alpha-01', accountKey: 'ck:ag:demo-alpha', planTier: 'ULTRA', isCurrent: true,
            cockpitReady: true, loggedIn: true, canPin: true,
            models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon', quotaPercent: 92 }],
            availableModels: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon', quotaPercent: 92 }],
          }],
          availableNickModels: [],
        },
      };
    },
    listTasks: async () => {
      listTasksCalls += 1;
      return [{ id: 't-boot', title: 'Boot Task', status: 'todo', agents: [{ name: 'w1', nickId: 'ag-ck-1', model: 'gemini-4-neon-high', mission: 'Work' }] }];
    },
    nickCatalog: async () => ({
      nicks: [{
        id: 'ag-ck-1', label: 'Lead Alpha', email: 'alpha@example.com', provider: 'antigravity', authMode: 'ag-default',
        cockpitAccountId: 'ck-alpha-01', planTier: 'ULTRA', isCurrent: true, loggedIn: true, canPin: true,
        models: [{ id: 'gemini-4-neon-high', quotaPercent: 90 }], availableModels: [{ id: 'gemini-4-neon-high', quotaPercent: 90 }],
      }],
      availableNickModels: [],
    }),
    agDispatchChat: async (payload) => {
      dispatchCalls += 1;
      return { ok: true, pushed: true, primary: { ok: true, pushed: true, conversationId: 'c-1' }, task: { ...payload, status: 'running' } };
    },
    refreshModelsLive: async () => ({ ok: true, count: 0, updated: true, capturedAt: '2026-12-05T10:09:00Z' }),
  });

  // Simulate task:progress arriving BEFORE boot snapshot resolves while S.tasks is still empty
  h.emitStateEvent({ type: 'task:progress', payload: { taskId: 't-boot', status: 'running' } });

  // Partial snapshot where tasks slice is omitted/failed -> recovers tasks via listTasks and replays queued progress!
  resolveBootSnapshot({
    status: { surfaces: { antigravity: { ide: true, agent: true, cli: true }, codex: { cli: true }, github: { cli: true, ide: false } }, codex: { loggedIn: true }, gh: { loggedIn: true, account: 'dev' }, codexMcp: { ok: true, toolCount: 2 } },
    agInfo: { connected: true, conversationsDir: '/tmp/conversations' },
    models: { models: [], available: [], capturedAt: '2026-12-05T10:00:00Z' },
    nickCatalog: { nicks: [{ id: 'ag-ck-1', email: 'alpha@example.com', provider: 'antigravity', authMode: 'ag-default', planTier: 'ULTRA', isCurrent: true, loggedIn: true, canPin: true, models: [{ id: 'gemini-4-neon-high', quotaPercent: 90 }], availableModels: [{ id: 'gemini-4-neon-high', quotaPercent: 90 }] }], availableNickModels: [] },
    conversations: { defaultConversationsDir: '/tmp/conversations', items: [] },
  });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(listTasksCalls, 1, 'partial snapshot missing tasks must recover tasks slice cleanly');
  const recoveredBootTask = vm.runInContext("S.tasks.find((t) => t.id === 't-boot')", h.ctx);
  assert.strictEqual(recoveredBootTask && recoveredBootTask.status, 'running', 'mid-boot task:progress event must replay onto recovered tasks');
  assert.strictEqual(forceSnapshotCalls, 1, 'refreshModelsLive updated:true with count:0 must trigger forced refresh');

  // Render todo card and verify no nested role="button" & quick dispatch works independently
  vm.runInContext("S.tasks = [{ id: 't-todo', title: 'Quick Push', status: 'todo', agents: [{ name: 'w1', nickId: 'ag-ck-1', model: 'gemini-4-neon-high', mission: 'Do' }] }]; AGY.boardView.renderBoard();", h.ctx);
  const quickBtn = h.root.querySelector('.card-quick-dispatch');
  const cardMainBtn = h.root.querySelector('.card-main-btn');
  assert.ok(quickBtn && cardMainBtn, 'both card-main-btn and card-quick-dispatch must exist as sibling buttons');
  assert.strictEqual(cardMainBtn.contains(quickBtn), false, 'card-quick-dispatch must NOT be nested inside card-main-btn');
  quickBtn.click();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(dispatchCalls, 1, 'clicking quick dispatch fires dispatch without opening drawer');
  assert.strictEqual(h.root.querySelector('#drawer').hidden, true);

  // Hidden document defers WS cockpit:changed burst until visibilitychange
  const prevForceCalls = forceSnapshotCalls;
  h.doc.hidden = true;
  h.emitStateEvent({ type: 'cockpit:changed', payload: {} });
  h.flushTimers();
  assert.strictEqual(forceSnapshotCalls, prevForceCalls, 'cockpit:changed must defer force refresh while document is hidden');
  h.doc.hidden = false;
  h.triggerDocEvent('visibilitychange');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(forceSnapshotCalls, prevForceCalls + 1, 'pending hidden cockpit update flushes once when window becomes visible');

  // Accounts view aria-expanded, parallel form focus return & clean ck-card
  vm.runInContext("AGY.app.view('accounts')", h.ctx);
  await new Promise((r) => setImmediate(r));
  const addBtn = h.root.querySelector('#ck-btn-add-nick');
  const closeBtn = h.root.querySelector('#btn-close-parallel');
  assert.strictEqual(addBtn.getAttribute('aria-expanded'), 'false');
  addBtn.click();
  h.flushTimers();
  assert.strictEqual(addBtn.getAttribute('aria-expanded'), 'true');
  assert.strictEqual(h.root.querySelector('#parallel-setup-block').hidden, false);
  assert.strictEqual(h.doc.activeElement.id, 'nf-agprofile-label-nested', 'opening parallel form moves focus to visible form input');
  closeBtn.click();
  assert.strictEqual(addBtn.getAttribute('aria-expanded'), 'false');
  assert.strictEqual(h.root.querySelector('#parallel-setup-block').hidden, true);
  assert.strictEqual(h.doc.activeElement, addBtn, 'closing parallel form restores focus to addBtn');

  // Verify force probe supersedes cache and fault recovery sets __agyInitReady even if listTasks rejects
  status.invalidateStatusCache();
  const f1 = status.getAllStatus({ force: true, useCache: true });
  const n1 = status.getAllStatus({ useCache: true });
  assert.strictEqual(f1, n1, 'concurrent normal call joins in-flight force probe cleanly');
  await f1;

  const hErr = createRendererVmHarness({
    appSnapshot: async () => { throw new Error('snapshot down'); },
    listTasks: async () => { throw new Error('tasks read failed'); },
    agConversations: async () => { throw new Error('convs failed'); },
  });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(vm.runInContext('Boolean(window.__agyInitReady)', hErr.ctx), true, '__agyInitReady must still be set if boot snapshot & listTasks fail');
});
