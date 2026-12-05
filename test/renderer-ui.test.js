'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class MockNode {}

class MockTextNode extends MockNode {
  constructor(text) {
    super();
    this.nodeValue = String(text ?? '');
  }
  get textContent() {
    return this.nodeValue;
  }
  set textContent(v) {
    this.nodeValue = String(v ?? '');
  }
}

class MockClassList {
  constructor(el) {
    this.el = el;
  }
  _set() {
    return new Set(String(this.el.className || '').split(/\s+/).filter(Boolean));
  }
  add(...tokens) {
    const s = this._set();
    tokens.filter(Boolean).forEach((t) => s.add(t));
    this.el.className = [...s].join(' ');
  }
  remove(...tokens) {
    const s = this._set();
    tokens.forEach((t) => s.delete(t));
    this.el.className = [...s].join(' ');
  }
  contains(token) {
    return this._set().has(token);
  }
  toggle(token, force) {
    const has = this.contains(token);
    const shouldAdd = force === undefined ? !has : Boolean(force);
    if (shouldAdd) this.add(token);
    else this.remove(token);
    return shouldAdd;
  }
}

class MockElement extends MockNode {
  constructor(tagName) {
    super();
    this.tagName = String(tagName || 'div').toUpperCase();
    this.id = '';
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.checked = false;
    this.title = '';
    this.attributes = {};
    this.dataset = {};
    this.style = { setProperty() {} };
    this.children = [];
    this.listeners = {};
    this.classList = new MockClassList(this);
  }
  setAttribute(k, v) {
    const str = String(v ?? '');
    this.attributes[k] = str;
    if (k === 'id') this.id = str;
    else if (k === 'class') this.className = str;
    else if (k === 'title') this.title = str;
    else if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
  }
  addEventListener(type, fn) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
  }
  append(...nodes) {
    for (const n of nodes) {
      if (n == null) continue;
      if (n instanceof MockDocumentFragment) {
        this.children.push(...n.children);
      } else if (n instanceof MockNode) {
        this.children.push(n);
      } else {
        this.children.push(new MockTextNode(String(n)));
      }
    }
  }
  appendChild(node) {
    this.append(node);
    return node;
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  get firstChild() {
    return this.children[0] || null;
  }
  get textContent() {
    return this.children.map((c) => c.textContent || '').join('');
  }
  set textContent(v) {
    this.children = v === '' || v == null ? [] : [new MockTextNode(String(v))];
  }
  focus() {}
  scrollIntoView() {}
  contains(other) {
    if (this === other) return true;
    return this.children.some((c) => c instanceof MockElement && c.contains(other));
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 240, height: 240 };
  }
  getClientRects() {
    return this.hidden ? [] : [{ width: 240, height: 240 }];
  }
  closest() {
    return null;
  }
  matches(sel) {
    if (sel.startsWith('#')) return this.id === sel.slice(1);
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }
  querySelectorAll(sel) {
    const out = [];
    const visit = (node) => {
      for (const ch of node.children || []) {
        if (ch instanceof MockElement) {
          if (matchesSelectorSimple(ch, sel)) out.push(ch);
          visit(ch);
        }
      }
    };
    visit(this);
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

class MockDocumentFragment extends MockNode {
  constructor() {
    super();
    this.children = [];
  }
  append(...nodes) {
    for (const n of nodes) {
      if (n == null) continue;
      this.children.push(n instanceof MockNode ? n : new MockTextNode(String(n)));
    }
  }
  get textContent() {
    return this.children.map((c) => c.textContent || '').join('');
  }
}

function matchesSelectorSimple(el, sel) {
  if (!sel) return false;
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  if (sel.startsWith('.')) {
    const classes = sel.split('.').filter(Boolean);
    return classes.every((c) => el.classList.contains(c));
  }
  const attrMatch = sel.match(/^\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
  if (attrMatch) {
    const [, attr, val] = attrMatch;
    const got = el.getAttribute(attr);
    if (got === null) return false;
    return val === undefined ? true : got === val;
  }
  return el.tagName === sel.toUpperCase();
}

class MockCSSStyleSheet {
  constructor() {
    this.cssText = '';
  }
  replaceSync(txt) {
    this.cssText = String(txt ?? '');
  }
}

function resolveRendererScriptsFromHtml(rendererDir) {
  const htmlPath = path.join(rendererDir, 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const scripts = [];
  const re = /<script\b[^>]*\bsrc="([^"]+)"[^>]*>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const rel = String(m[1] || '').trim();
    if (rel && !rel.startsWith('http')) {
      scripts.push(rel);
    }
  }
  return scripts.length ? scripts : ['app.js'];
}

function createRendererHarness(bridgeOverrides = {}) {
  const root = new MockElement('body');
  const ids = [
    'tab-board', 'tab-office', 'tab-accounts', 'top-active-nick', 'top-nick-email', 'conn',
    'top-open-ag-agent', 'top-open-ag-ide', 'top-open-ag-cli',
    'btn-overlay', 'btn-lang', 'btn-theme', 'theme-pop', 'theme-modes', 'theme-accents', 'btn-new',
    'view-board', 'view-office', 'view-accounts',
    'board-stage-pills', 'stage-pill-all', 'stage-pill-todo', 'stage-pill-running', 'stage-pill-done',
    'board-layout-pills', 'layout-pill-columns', 'layout-pill-grid', 'layout-pill-list',
    'board-search', 'board-stats', 'board-hint', 'board-canvas',
    'office-state', 'office-floor', 'office-lowlag-btn', 'office-mouse-btn', 'office-floor-btn',
    'office-reload', 'office-pw', 'office-ext', 'office-toggle', 'office-host', 'office-empty', 'office-log',
    'models-time', 'ck-ready-banner', 'ck-search', 'ck-sort', 'ck-btn-add-nick', 'btn-refresh-models',
    'ck-btn-open-cockpit', 'cockpit-grid', 'parallel-setup-block', 'btn-close-parallel', 'nick-hub-summary', 'dual-grid', 'nick-form', 'nf-desc',
    'nf-fields-agprofile', 'nf-agprofile-label', 'nf-agprofile-btn',
    'nf-fields-codex', 'nf-codex-label', 'nf-codex-btn',
    'nf-fields-adc', 'nf-adc-label', 'nf-adc-project', 'nf-adc-btn',
    'acct-grid', 'drawer-backdrop', 'drawer', 'd-status-pill', 'd-title', 'd-dirty', 'd-close',
    'd-goal', 'd-proj-details', 'd-proj-chip', 'd-open-ag', 'd-open-ide', 'd-open-cli', 'd-project', 'd-reset-ag-dir', 'd-pick', 'd-pick-conv-file',
    'd-mode-new', 'd-mode-existing', 'd-refresh-convs', 'd-conv-existing-wrap', 'd-link', 'd-conv-hint',
    'd-avail', 'd-tile-scale', 'd-tile-scale-val', 'd-ready-nicks', 'd-dual-ag-notice', 'd-agents',
    'd-add-agent', 'd-codex', 'd-errors', 'd-chat-wrap', 'd-run', 'd-chat',
    'd-delete', 'd-status', 'd-save', 'd-copy-ag2', 'd-copy', 'd-dispatch', 'toast',
  ];
  for (const id of ids) {
    const tag = id.includes('search') || id === 'd-title' || id === 'd-project' || id === 'd-tile-scale' || id === 'd-codex'
      ? 'input'
      : id === 'd-goal'
      ? 'textarea'
      : id === 'd-link' || id === 'ck-sort'
      ? 'select'
      : 'div';
    const el = new MockElement(tag);
    el.setAttribute('id', id);
    if (id === 'drawer-backdrop' || id === 'drawer' || id === 'theme-pop' || id === 'd-dual-ag-notice' || id === 'd-copy-ag2') {
      el.hidden = true;
    }
    root.append(el);
  }
  const boardCanvas = root.querySelector('#board-canvas');
  for (const st of ['todo', 'running', 'done']) {
    const col = new MockElement('div');
    col.setAttribute('class', 'col');
    col.setAttribute('data-status', st);
    const head = new MockElement('div');
    head.setAttribute('class', 'col-head');
    head.setAttribute('data-col-toggle', st);
    const cnt = new MockElement('span');
    cnt.setAttribute('class', 'count');
    head.append(cnt);
    const body = new MockElement('div');
    body.setAttribute('class', 'col-body');
    col.append(head, body);
    boardCanvas.append(col);
  }

  const documentElement = new MockElement('html');
  const documentMock = {
    documentElement,
    body: root,
    activeElement: root,
    adoptedStyleSheets: [],
    createElement: (tag) => new MockElement(tag),
    createElementNS: (_ns, tag) => new MockElement(tag),
    createTextNode: (txt) => new MockTextNode(txt),
    createDocumentFragment: () => new MockDocumentFragment(),
    getElementById: (id) => root.querySelector(`#${id}`),
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener: () => {},
  };

  let stateEventListener = null;
  const defaultBridge = {
    statusAll: async () => ({
      surfaces: {
        antigravity: { ide: true, agent: true, cli: true, cliVersion: 'agy 0.2.1' },
        codex: { ide: false, agent: false, cli: true, ideInstalled: true },
        github: { ide: false, agent: false, cli: true },
      },
      codex: { loggedIn: true, version: 'codex 0.1.0' },
      codexMcp: { ok: true, toolCount: 2 },
      gh: { loggedIn: true, account: 'octo-dev' },
    }),
    loadModels: async () => ({ models: [], available: [], capturedAt: '2026-12-05T07:00:00Z' }),
    nickCatalog: async () => ({ nicks: [], availableNickModels: [] }),
    refreshNickQuota: async () => ({ nicks: [], availableNickModels: [] }),
    listTasks: async () => [],
    agInfo: async () => ({ connected: true, conversationsDir: '/tmp/conversations' }),
    agConversations: async () => ({ defaultConversationsDir: '/tmp/conversations', items: [] }),
    refreshModelsLive: async () => ({ count: 0 }),
    overlayStatus: async () => ({ enabled: false, visible: false }),
    onOverlayChanged: () => () => {},
    onStateEvent: (cb) => {
      stateEventListener = cb;
      return () => {
        if (stateEventListener === cb) stateEventListener = null;
      };
    },
    officeHide: () => {},
    ...bridgeOverrides,
  };

  const sandbox = {
    console,
    Node: MockNode,
    HTMLElement: MockElement,
    CSSStyleSheet: MockCSSStyleSheet,
    document: documentMock,
    localStorage: {
      _m: new Map(),
      getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
      setItem(k, v) { this._m.set(k, String(v)); },
    },
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
  };
  sandbox.window = {
    ...sandbox,
    innerWidth: 1280,
    innerHeight: 800,
    team: defaultBridge,
    agy: defaultBridge,
    api: defaultBridge,
    addEventListener: () => {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    confirm: () => true,
  };
  sandbox.api = defaultBridge;

  const rendererDir = path.join(__dirname, '..', 'src', 'renderer');
  const scriptList = resolveRendererScriptsFromHtml(rendererDir);
  const ctx = vm.createContext(sandbox);
  for (const rel of scriptList) {
    const fullPath = path.join(rendererDir, rel);
    const code = fs.readFileSync(fullPath, 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }
  return {
    ctx,
    root,
    documentMock,
    scriptList,
    emitStateEvent: (evt) => stateEventListener && stateEventListener(evt),
  };
}

test('renderAccounts separates GitHub CLI (gh.loggedIn) from Git trên IDE (surfaces.github.ide)', async () => {
  const { ctx, root } = createRendererHarness({
    statusAll: async () => ({
      surfaces: {
        antigravity: { ide: true, agent: true, cli: false, cliVersion: 'agy 0.2.1' },
        codex: { ide: false, agent: false, cli: true, ideInstalled: false },
        github: { ide: false, agent: false, cli: true },
      },
      codex: { loggedIn: true, version: '0.1.0' },
      codexMcp: { ok: false, toolCount: 0 },
      gh: { loggedIn: true, account: 'dev-account' },
    }),
  });

  // Wait for async init()
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  await vm.runInContext('renderAccounts()', ctx);
  const acctGrid = root.querySelector('#acct-grid');
  const surfaces = acctGrid.querySelectorAll('.surface');
  const byTitle = new Map();
  for (const s of surfaces) {
    const lbl = s.querySelector('.surface-label');
    const bdg = s.querySelector('.badge');
    if (lbl && bdg) {
      byTitle.set(lbl.textContent.trim(), {
        done: s.classList.contains('done'),
        badgeText: bdg.textContent.trim(),
      });
    }
  }

  assert.strictEqual(byTitle.get('GitHub CLI (gh)').done, true);
  assert.strictEqual(byTitle.get('GitHub CLI (gh)').badgeText, 'Đã đăng nhập');
  assert.strictEqual(byTitle.get('Git trên IDE').done, false);
  assert.strictEqual(byTitle.get('Git trên IDE').badgeText, 'Chưa đăng nhập');
});

test('planTaskAgWindows matches backend planTaskAgExecution for single isolated ag-profile vs switchable Cockpit nick', async () => {
  const prompt = require('../src/lib/prompt');
  const catalogNicks = [
    {
      id: 'agwin-local-only',
      label: 'Local Isolated Window',
      email: 'isolated.local@example.com',
      provider: 'antigravity',
      authMode: 'ag-profile',
      loggedIn: true,
      canPin: true,
      isCurrent: false,
      canSwitchAndPin: false,
      cockpitAccountId: null,
      models: [{ id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen', quotaPercent: 90 }],
      availableModels: [{ id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen', quotaPercent: 90 }],
    },
    {
      id: 'ag-ck-switchable',
      label: 'Cockpit Switchable',
      email: 'cockpit.switch@example.com',
      provider: 'antigravity',
      authMode: 'ag-profile',
      loggedIn: true,
      canPin: true,
      isCurrent: false,
      cockpitReady: true,
      canSwitchAndPin: true,
      cockpitAccountId: 'ck-acc-02',
      models: [{ id: 'claude-sonnet-5', displayName: 'Claude Sonnet 5', quotaPercent: 85 }],
      availableModels: [{ id: 'claude-sonnet-5', displayName: 'Claude Sonnet 5', quotaPercent: 85 }],
    },
    {
      id: 'adc-cli-01',
      label: 'ADC CLI',
      provider: 'antigravity',
      authMode: 'ag-adc',
      loggedIn: true,
      canPin: true,
      gcpProject: 'demo-proj-01',
      models: [{ id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen', quotaPercent: 100 }],
      availableModels: [{ id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen', quotaPercent: 100 }],
    },
  ];

  let capturedSecArgs = null;
  const { ctx, root } = createRendererHarness({
    nickCatalog: async () => ({ nicks: catalogNicks, availableNickModels: catalogNicks }),
    secondaryAgPrompt: async (taskSnap, specificId) => {
      capturedSecArgs = { taskSnap, specificId };
      return '/swarm isolated prompt';
    },
  });

  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  // Case A: Single non-switchable local ag-profile -> secondary isolated window (Copy riêng AG #2 + Mở cửa sổ riêng visible!)
  const taskIsolatedOnly = {
    id: 't-iso',
    title: 'Isolated Single Nick Task',
    agents: [{ name: 'worker-iso', nickId: 'agwin-local-only', model: 'gemini-4-hydrogen-high', mission: 'Test' }],
  };
  const backendPlanA = prompt.planTaskAgExecution(taskIsolatedOnly, catalogNicks);
  const uiPlanA = vm.runInContext(`planTaskAgWindows(${JSON.stringify(taskIsolatedOnly)})`, ctx);
  assert.strictEqual(backendPlanA.primarySwarmNickId, null);
  assert.deepStrictEqual(backendPlanA.isolatedWindowNickIds, ['agwin-local-only']);
  assert.strictEqual(uiPlanA.acc1, null);
  assert.deepStrictEqual(
    Array.from(uiPlanA.secondaryAgNicks, (n) => n.id),
    ['agwin-local-only']
  );

  // Open drawer with this single local isolated nick -> #d-copy-ag2 and #d-dual-ag-notice must both show
  vm.runInContext(
    `S.tasks = [${JSON.stringify(taskIsolatedOnly)}]; openDrawer('t-iso');`,
    ctx
  );
  assert.strictEqual(root.querySelector('#d-copy-ag2').hidden, false);
  const noticeA = root.querySelector('#d-dual-ag-notice');
  assert.strictEqual(noticeA.hidden, false);
  assert.match(noticeA.textContent, /Mở cửa sổ riêng/);
  assert.match(noticeA.textContent, /Copy riêng AG #2/);

  // Case B: Single Cockpit-switchable nick (+ ag-adc ignored) -> primary swarm window, zero secondary AG window
  const taskCockpitSingle = {
    id: 't-ck',
    title: 'Cockpit Switchable Task',
    agents: [
      { name: 'worker-ck', nickId: 'ag-ck-switchable', model: 'claude-sonnet-5', mission: 'Main' },
      { name: 'worker-adc', nickId: 'adc-cli-01', model: 'gemini-4-hydrogen-high', mission: 'ADC' },
    ],
  };
  const backendPlanB = prompt.planTaskAgExecution(taskCockpitSingle, catalogNicks);
  const uiPlanB = vm.runInContext(`planTaskAgWindows(${JSON.stringify(taskCockpitSingle)})`, ctx);
  assert.strictEqual(backendPlanB.primarySwarmNickId, 'ag-ck-switchable');
  assert.deepStrictEqual(backendPlanB.isolatedWindowNickIds, []);
  assert.strictEqual(uiPlanB.acc1.id, 'ag-ck-switchable');
  assert.strictEqual(uiPlanB.secondaryAgNicks.length, 0);

  // Case C: Dual nicks (Cockpit switchable + local isolated) -> copySecondaryAgPrompt sends FULL unfiltered task
  const taskDual = {
    id: 't-dual',
    title: 'Dual Task',
    agents: [
      { name: 'w1', nickId: 'ag-ck-switchable', model: 'claude-sonnet-5', mission: 'M1' },
      { name: 'w2', nickId: 'agwin-local-only', model: 'gemini-4-hydrogen-high', mission: 'M2' },
    ],
  };
  await vm.runInContext(
    `S.tasks = [${JSON.stringify(taskDual)}]; openDrawer('t-dual'); copySecondaryAgPrompt('agwin-local-only');`,
    ctx
  );
  assert.ok(capturedSecArgs, 'secondaryAgPrompt must be called');
  assert.strictEqual(capturedSecArgs.specificId, 'agwin-local-only');
  assert.strictEqual(capturedSecArgs.taskSnap.agents.length, 2);
});

const hasModularUi = fs.existsSync(path.join(__dirname, '..', 'src', 'renderer', 'state', 'store.js'));

test(
  'modular v1.0.0 UI: store subscribe/dispatch, onStateEvent task:progress, Option 1 notice & CSSStyleSheet rules',
  { skip: !hasModularUi ? 'modular UI modules not merged in this worktree' : false },
  async () => {
    const catalogNicks = [
      {
        id: 'ag-default',
        label: 'AG Alpha',
        email: 'alpha@example.com',
        provider: 'antigravity',
        authMode: 'ag-default',
        cockpitAccountId: 'ck-a',
        isCurrent: true,
        cockpitReady: true,
        canAutoSeedWindow: true,
        canSwitchAndPin: true,
        loggedIn: true,
        canPin: true,
        models: [{ id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen', quotaPercent: 90 }],
        availableModels: [{ id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen', quotaPercent: 90 }],
      },
      {
        id: 'ag-ck-beta',
        label: 'AG Beta',
        email: 'beta@example.com',
        provider: 'antigravity',
        authMode: 'ag-profile',
        cockpitAccountId: 'ck-b',
        isCurrent: false,
        cockpitReady: true,
        canAutoSeedWindow: true,
        canSwitchAndPin: true,
        loggedIn: false,
        canPin: false,
        models: [{ id: 'claude-opus-5-5-high', displayName: 'Claude Opus 5.5', quotaPercent: 85 }],
        availableModels: [{ id: 'claude-opus-5-5-high', displayName: 'Claude Opus 5.5', quotaPercent: 85 }],
      },
    ];

    const taskDual = {
      id: 't-mod-1',
      title: 'Initial Title',
      status: 'running',
      agents: [
        { name: 'w1', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'M1' },
        { name: 'w2', nickId: 'ag-ck-beta', model: 'claude-opus-5-5-high', mission: 'M2' },
      ],
      secondarySessions: [
        { nickId: 'ag-ck-beta', email: 'beta@example.com', conversationId: 'conv-beta-1234', daemonPid: 4321, pushed: true },
      ],
    };

    const { ctx, root, documentMock, scriptList, emitStateEvent } = createRendererHarness({
      nickCatalog: async () => ({ nicks: catalogNicks, availableNickModels: catalogNicks }),
      listTasks: async () => [taskDual],
    });

    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    assert.ok(scriptList.includes('i18n/messages.js'));
    assert.ok(scriptList.includes('state/store.js'));
    assert.ok(scriptList.includes('components/account-card.js'));
    assert.ok(scriptList.includes('views/task-drawer.js'));

    const modules = Array.from(vm.runInContext('window.__agySelftest.getModules()', ctx));
    for (const modName of ['i18n', 'store', 'topbar', 'agentTile', 'accountCard', 'boardView', 'taskDrawer', 'accountsView', 'officeView', 'app']) {
      assert.ok(modules.includes(modName), `Missing AGY.${modName}`);
    }
    const expectedVer = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
    assert.strictEqual(vm.runInContext('window.__agySelftest.version', ctx), expectedVer);

    // Store reactive subscribe & dispatch
    const seenActions = vm.runInContext(`
      (() => {
        const log = [];
        const off = AGY.store.subscribe((_s, meta) => log.push(meta.type));
        AGY.store.dispatch({ type: 'SET_READY_MIN_PCT', readyMinPct: 60 });
        off();
        return { log, readyMinPct: AGY.store.state.readyMinPct };
      })()
    `, ctx);
    assert.ok(seenActions.log.includes('SET_READY_MIN_PCT'));
    assert.strictEqual(seenActions.readyMinPct, 60);

    // Open drawer, simulate user editing title, then receive onStateEvent task:progress -> preserves title while updating status & secondarySessions!
    vm.runInContext(`openDrawer('t-mod-1'); S.current.title = 'Unsaved User Draft';`, ctx);
    emitStateEvent({
      type: 'task:progress',
      payload: {
        taskId: 't-mod-1',
        status: 'done',
        secondarySessions: [
          { nickId: 'ag-ck-beta', email: 'beta@example.com', conversationId: 'conv-beta-1234', daemonPid: 4321, pushed: true, status: 'done' },
        ],
      },
    });
    assert.strictEqual(vm.runInContext('S.current.title', ctx), 'Unsaved User Draft');
    assert.strictEqual(vm.runInContext('S.current.status', ctx), 'done');

    // Option 1 .dual-ag-notice + CSSStyleSheet dynamic rule (no inline style= on #drawer or #d-agents)
    const noticeText = root.querySelector('#d-dual-ag-notice').textContent;
    assert.match(noticeText, /Tự động đăng nhập sẵn & đẩy thẳng song song đa cửa sổ AG/);
    assert.match(noticeText, /beta@example\.com/);
    assert.strictEqual(root.querySelector('#drawer').getAttribute('style'), null);
    assert.strictEqual(root.querySelector('#d-agents').getAttribute('style'), null);
    assert.ok(documentMock.adoptedStyleSheets.length >= 1);
    assert.match(documentMock.adoptedStyleSheets[0].cssText, /--agent-tile-min/);

    // #12: formatDispatchToast handles { primary, secondary } outcomes accurately
    const toastCases = vm.runInContext(`
      (() => {
        const winPlanDual = { acc1: { id: 'ag-default' }, secondaryAgNicks: [{ id: 'ag-ck-beta', email: 'beta@example.com' }] };
        const winPlanIsoOnly = { acc1: null, secondaryAgNicks: [{ id: 'ag-ck-beta', email: 'beta@example.com' }] };
        const bothOk = AGY.boardView.formatDispatchToast(
          { primary: { ok: true, pushed: true }, secondary: [{ email: 'beta@example.com', pushed: true }] },
          winPlanDual,
          {},
          'genz'
        );
        const partialSecFail = AGY.boardView.formatDispatchToast(
          { primary: { ok: true, pushed: true }, secondary: [{ email: 'beta@example.com', pushed: false, error: 'Timeout' }] },
          winPlanDual,
          {},
          'genz'
        );
        const primaryFailSecOk = AGY.boardView.formatDispatchToast(
          { primary: { ok: false, pushed: false, error: 'Daemon offline' }, secondary: [{ email: 'beta@example.com', pushed: true }] },
          winPlanDual,
          {},
          'genz'
        );
        const secOnlyOk = AGY.boardView.formatDispatchToast(
          { primary: { ok: true, pushed: false, mode: 'isolated-only' }, secondary: [{ email: 'beta@example.com', pushed: true }] },
          winPlanIsoOnly,
          {},
          'genz'
        );
        const bothFail = AGY.boardView.formatDispatchToast(
          { primary: { ok: false, pushed: false, error: 'No daemon' }, secondary: [{ email: 'beta@example.com', pushed: false, error: 'No token' }] },
          winPlanDual,
          {},
          'genz'
        );
        return { bothOk, partialSecFail, primaryFailSecOk, secOnlyOk, bothFail };
      })()
    `, ctx);
    assert.match(toastCases.bothOk, /song song cả cửa sổ chính lẫn 1 cửa sổ AG phụ/);
    assert.match(toastCases.partialSecFail, /beta@example\.com \(Timeout\)/);
    assert.match(toastCases.primaryFailSecOk, /cửa sổ AG phụ.*beta@example\.com/);
    assert.match(toastCases.primaryFailSecOk, /Daemon offline/);
    assert.match(toastCases.secOnlyOk, /cửa sổ Antigravity độc lập/);
    assert.match(toastCases.bothFail, /copy sẵn prompt|clipboard/i);
  }
);

