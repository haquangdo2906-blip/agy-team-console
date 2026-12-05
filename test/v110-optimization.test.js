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
  const win = {
    isDestroyed: () => false,
    webContents: {
      mainFrame: { url: pathToFileURL(rendererPath).href },
      isDestroyed: () => false,
      send: () => {},
    },
  };
  win.webContents.mainFrame.__proto__ = {};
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
  const callTrusted = (channel, ...args) =>
    handlers.get(channel)(
      { sender: win.webContents, senderFrame: win.webContents.mainFrame },
      ...args
    );
  const callUntrusted = (channel, ...args) =>
    handlers.get(channel)(
      { sender: win.webContents, senderFrame: { url: 'https://evil.example/index.html' } },
      ...args
    );
  return { handlers, dispose, callTrusted, callUntrusted };
}

test('v1.1.0 backend optimization: app:snapshot batched IPC & sender trust check', async () => {
  const rendererHtml = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
  const h = createHarnessPathMock(rendererHtml);
  try {
    assert.ok(h.handlers.has('app:snapshot'), 'app:snapshot IPC handler must be registered');
    assert.throws(() => h.callUntrusted('app:snapshot', {}), /Unauthorized IPC sender/);

    const snap = await h.callTrusted('app:snapshot', { includeTasks: true, includeConversations: true });
    assert.ok(snap.status && snap.status.surfaces, 'snapshot.status must include surfaces');
    assert.ok(snap.agInfo && 'conversationsDir' in snap.agInfo, 'snapshot.agInfo must include conversationsDir');
    assert.ok(snap.models && Array.isArray(snap.models.models), 'snapshot.models must include models array');
    assert.ok(snap.nickCatalog && Array.isArray(snap.nickCatalog.nicks), 'snapshot.nickCatalog must include nicks array');
    assert.ok(Array.isArray(snap.tasks), 'snapshot.tasks must be included when includeTasks:true');
    assert.ok(snap.conversations && Array.isArray(snap.conversations.items), 'snapshot.conversations must be included when includeConversations:true');
  } finally {
    h.dispose();
  }
});

test('v1.1.0 status TTL cache coalesces calls and invalidateStatusCache resets it', async () => {
  status.invalidateStatusCache();
  const s1 = await status.getAllStatus({ useCache: true });
  const s2 = await status.getAllStatus({ useCache: true });
  assert.strictEqual(s1.checkedAt, s2.checkedAt, 'cached call within TTL should return identical checkedAt');

  status.invalidateStatusCache();
  await new Promise((r) => setTimeout(r, 15));
  const s3 = await status.getAllStatus({ useCache: true });
  assert.notStrictEqual(s1.checkedAt, s3.checkedAt, 'invalidated cache should recompute status');
});

test('v1.1.0 simplified UI: 1-trip boot, debounced events, clean ck-card & collapsible parallel setup', async () => {
  const { createRendererHarness } = (() => {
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
      constructor(tag) {
        super();
        this.tagName = String(tag || 'div').toUpperCase();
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
      click() { (this.listeners.click || []).forEach((fn) => fn({ target: this, currentTarget: this, stopPropagation() {}, preventDefault() {} })); }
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
      focus() {} scrollIntoView() {} contains(o) { return this === o || this.children.some((c) => c instanceof MockElement && c.contains(o)); }
      closest() { return null; } getClientRects() { return this.hidden ? [] : [{ width: 100, height: 100 }]; }
      getBoundingClientRect() { return { left: 0, top: 0, width: 240, height: 240 }; }
      querySelectorAll(sel) {
        const out = [];
        const match = (el) => {
          if (sel.startsWith('#')) return el.id === sel.slice(1);
          if (sel.startsWith('.')) return sel.split('.').filter(Boolean).every((c) => el.classList.contains(c));
          const am = sel.match(/^\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
          if (am) { const g = el.getAttribute(am[1]); return g !== null && (am[2] === undefined || g === am[2]); }
          return el.tagName === sel.toUpperCase();
        };
        const visit = (node) => { for (const c of node.children || []) { if (c instanceof MockElement) { if (match(c)) out.push(c); visit(c); } } };
        visit(this);
        return out;
      }
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    }
    class MockDocumentFragment extends MockNode {
      constructor() { super(); this.children = []; }
      append(...nodes) { for (const n of nodes) if (n != null) this.children.push(n instanceof MockNode ? n : new MockTextNode(String(n))); }
    }
    class MockCSSStyleSheet { constructor() { this.cssText = ''; } replaceSync(t) { this.cssText = String(t ?? ''); } }

    return {
      createRendererHarness(bridgeOverrides = {}) {
        const root = new MockElement('body');
        const htmlPath = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
        const html = fs.readFileSync(htmlPath, 'utf8');
        const idMatches = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
        for (const id of new Set(idMatches)) {
          const el = new MockElement(id.includes('search') || id === 'd-project' || id === 'd-title' || id === 'd-tile-scale' || id === 'd-codex' ? 'input' : id === 'd-goal' ? 'textarea' : id === 'd-link' || id === 'ck-sort' ? 'select' : id === 'd-proj-details' ? 'details' : 'div');
          el.setAttribute('id', id);
          if (id === 'drawer-backdrop' || id === 'drawer' || id === 'theme-pop' || id === 'd-dual-ag-notice' || id === 'd-copy-ag2' || id === 'parallel-setup-block') el.hidden = true;
          root.append(el);
        }
        const boardCanvas = root.querySelector('#board-canvas');
        for (const st of ['todo', 'running', 'done']) {
          const col = new MockElement('div'); col.setAttribute('class', 'col'); col.setAttribute('data-status', st);
          const head = new MockElement('div'); head.setAttribute('class', 'col-head'); head.setAttribute('data-col-toggle', st);
          const cnt = new MockElement('span'); cnt.setAttribute('class', 'count'); head.append(cnt);
          const body = new MockElement('div'); body.setAttribute('class', 'col-body');
          col.append(head, body); boardCanvas.append(col);
        }
        const doc = {
          documentElement: new MockElement('html'), body: root, activeElement: root, adoptedStyleSheets: [], hidden: false,
          createElement: (t) => new MockElement(t), createElementNS: (_ns, t) => new MockElement(t),
          createTextNode: (t) => new MockTextNode(t), createDocumentFragment: () => new MockDocumentFragment(),
          getElementById: (id) => root.querySelector(`#${id}`), querySelector: (s) => root.querySelector(s),
          querySelectorAll: (s) => root.querySelectorAll(s), addEventListener: () => {},
        };
        let stateListener = null;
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
          setTimeout: (fn) => { if (typeof fn === 'function') scheduledTimeouts.push(fn); return scheduledTimeouts.length; },
          clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
        };
        const scheduledTimeouts = [];
        sandbox.window = { ...sandbox, innerWidth: 1280, innerHeight: 800, team: bridge, agy: bridge, api: bridge, addEventListener: () => {}, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }), confirm: () => true };
        sandbox.api = bridge;
        const rendererDir = path.join(__dirname, '..', 'src', 'renderer');
        const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)].map((m) => m[1]);
        const ctx = vm.createContext(sandbox);
        for (const rel of scripts) vm.runInContext(fs.readFileSync(path.join(rendererDir, rel), 'utf8'), ctx, { filename: rel });
        return { ctx, root, emitStateEvent: (e) => stateListener && stateListener(e), flushTimeouts: () => { while (scheduledTimeouts.length) scheduledTimeouts.shift()(); } };
      },
    };
  })();

  let snapshotCalls = 0;
  let liveCalls = 0;
  const h = createRendererHarness({
    appSnapshot: async () => {
      snapshotCalls += 1;
      return {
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
      };
    },
    refreshModelsLive: async () => { liveCalls += 1; return { ok: true, count: 0, updated: false }; },
  });

  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.strictEqual(snapshotCalls, 1, 'v1.1.0 boot must use a single appSnapshot call instead of redundant double-refresh');
  assert.strictEqual(liveCalls, 1, 'refreshModelsLive should run once after boot');

  // Switch to accounts tab and check clean ck-card & collapsed parallel-setup-block
  vm.runInContext("AGY.app.view('accounts')", h.ctx);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(h.root.querySelector('#parallel-setup-block').hidden, true, 'parallel setup block collapsed by default');
  h.root.querySelector('#ck-btn-add-nick').click();
  assert.strictEqual(h.root.querySelector('#parallel-setup-block').hidden, false, 'clicking Thêm hồ sơ toggles parallel setup open');
  assert.strictEqual(h.root.querySelector('#cockpit-grid').querySelectorAll('.key-tag').length, 0, 'raw ck:ag key-tag debug badges should not clutter cards');
  assert.strictEqual(h.root.querySelector('#acct-grid').querySelectorAll('.surface').length, 6, 'compact strip renders 6 native surfaces');
});
