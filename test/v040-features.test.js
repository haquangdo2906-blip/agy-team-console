'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.env.AGY_TEAM_DATA) {
  process.env.AGY_TEAM_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-team-v040-'));
}

const store = require('../src/lib/store');
const status = require('../src/lib/status');
const prompt = require('../src/lib/prompt');
const swarm = require('../src/lib/swarm');
const { installOfficeInputGuard } = require('../src/office-preload');

function makeMockOfficeWindow(initialMode = 'drag') {
  const winListeners = new Map();
  const docListeners = new Map();
  const storage = new Map();
  const sessionStore = new Map();
  const canvas = {
    id: 'scene',
    style: {},
    captured: new Set(),
    setPointerCapture(id) {
      this.captured.add(id);
    },
    hasPointerCapture(id) {
      return this.captured.has(id);
    },
    releasePointerCapture(id) {
      this.captured.delete(id);
    },
  };

  function Element() {}
  let lockRequests = 0;
  Element.prototype.requestPointerLock = function mockRequestLock() {
    lockRequests += 1;
    return Promise.resolve();
  };

  let nowMs = 1000;
  const doc = {
    pointerLockElement: null,
    hidden: false,
    exitPointerLock() {
      this.pointerLockElement = null;
    },
    getElementById(id) {
      return id === 'scene' ? canvas : null;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    emit(type, ev = {}) {
      for (const fn of docListeners.get(type) || []) fn(ev);
    },
  };

  const lookCalls = [];
  const player = {
    view: 'first',
    drag: null,
    keys: new Set(['KeyW']),
    lockFailed: false,
    lockPending: false,
    setView(v) {
      this.view = v;
    },
    clearKeys() {
      this.keys.clear();
    },
    unlock() {
      doc.pointerLockElement = null;
    },
    look(dyaw, dpitch) {
      lookCalls.push([dyaw, dpitch]);
    },
  };

  const win = {
    Element,
    document: doc,
    performance: { now: () => nowMs },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    sessionStorage: {
      getItem: (k) => (sessionStore.has(k) ? sessionStore.get(k) : null),
      setItem: (k, v) => sessionStore.set(k, String(v)),
    },
    __office: { player, settings: { view: 'first' } },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    emit(type, ev = {}) {
      for (const fn of winListeners.get(type) || []) fn(ev);
    },
    advanceTime(ms) {
      nowMs += ms;
    },
    getLockRequests: () => lockRequests,
    lookCalls,
    canvas,
    player,
    storage,
  };

  const api = installOfficeInputGuard(win, { mouseMode: initialMode });
  return { win, doc, player, canvas, api, lookCalls };
}

test('office-preload stabilizes mouse: blocks pointerLock in drag mode, clears stuck drag, prevents right-click walk, clamps spikes', () => {
  const { win, doc, player, canvas, api, lookCalls } = makeMockOfficeWindow('drag');

  // Default drag mode migrates third-person view and disables requestPointerLock
  assert.strictEqual(api.getMouseMode(), 'drag');
  assert.strictEqual(win.Element.prototype.requestPointerLock, undefined);
  const savedSettings = JSON.parse(win.storage.get('agent-office.settings'));
  assert.strictEqual(savedSettings.view, 'third');

  // Stuck drag when mouse buttons === 0 is cleared immediately (anti-slip)
  player.drag = { x: 100, y: 100, moved: 0 };
  win.emit('pointermove', { pointerType: 'mouse', buttons: 0, clientX: 180, clientY: 180, movementX: 80, movementY: 80 });
  assert.strictEqual(player.drag, null);

  // Leaving document clears non-locked drag
  player.drag = { x: 50, y: 50, moved: 2 };
  doc.emit('pointerleave', {});
  assert.strictEqual(player.drag, null);

  // Right-click release with tiny movement bumps moved > 5 so click-to-walk path is not triggered
  player.drag = { x: 20, y: 20, moved: 2 };
  win.emit('pointerup', { target: canvas, pointerType: 'mouse', button: 2, buttons: 0, pointerId: 1 });
  assert.strictEqual(player.drag.moved, 99);

  // Player.look clamps huge radian jumps (anti-spin)
  win.emit('pointerdown', { target: canvas, pointerType: 'mouse', button: 0, pointerId: 2 });
  player.look(4.5, -3.2);
  assert.strictEqual(lookCalls.length, 1);
  assert.ok(Math.abs(lookCalls[0][0]) <= 0.161);
  assert.ok(Math.abs(lookCalls[0][1]) <= 0.161);

  // Wheel delta is clamped
  const wheelEv = { target: canvas, deltaMode: 1, deltaY: 30 };
  win.emit('wheel', wheelEv);
  assert.strictEqual(wheelEv.deltaMode, 0);
  assert.strictEqual(wheelEv.deltaY, 80);

  // Switching to FPS mode restores stabilized requestPointerLock and drops initial lock-warp spike
  api.setMouseMode('fps');
  assert.strictEqual(api.getMouseMode(), 'fps');
  assert.strictEqual(typeof win.Element.prototype.requestPointerLock, 'function');
  doc.pointerLockElement = canvas;
  doc.emit('pointerlockchange');
  const warpSpike = { movementX: 420, movementY: -380 };
  win.emit('pointermove', warpSpike);
  assert.strictEqual(warpSpike.movementX, 0);
  assert.strictEqual(warpSpike.movementY, 0);
});

test('swarm.extractConvIdFromPath and listAgConversations discover AG chats dynamically and scrub secrets', () => {
  assert.ok(swarm.DEFAULT_CONVERSATIONS_ROOT.endsWith(path.join('.gemini', 'antigravity', 'conversations')));

  const parsedDb = swarm.extractConvIdFromPath(path.join(os.tmpdir(), 'conversations', '7a6708c4-58ba-4fe7.db-wal'));
  assert.ok(parsedDb);
  assert.strictEqual(parsedDb.convId, '7a6708c4-58ba-4fe7');
  assert.strictEqual(swarm.extractConvIdFromPath(path.join(os.tmpdir(), 'not-a-conv.txt')), null);
  assert.strictEqual(swarm.extractConvIdFromPath('../bad/evil..id.db'), null);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-agconv-'));
  const convDir = path.join(tmpRoot, 'conversations');
  const brainDir = path.join(tmpRoot, 'brain');
  fs.mkdirSync(convDir, { recursive: true });
  fs.mkdirSync(brainDir, { recursive: true });

  // Chat 1: User chat whose <USER_REQUEST> sits past a 40KB system prompt
  const c1 = '11111111-aaaa-bbbb-cccc-111111111111';
  fs.writeFileSync(path.join(convDir, `${c1}.db`), 'sqlite', 'utf8');
  const c1Logs = path.join(brainDir, c1, '.system_generated', 'logs');
  fs.mkdirSync(c1Logs, { recursive: true });
  const fakeKey = 's' + 'k-proj-' + 'Z'.repeat(26);
  const bigSysLine = JSON.stringify({ type: 'SYSTEM_MESSAGE', content: 'S'.repeat(42000) });
  const userLine = JSON.stringify({
    type: 'USER_INPUT',
    content: `<USER_REQUEST>\nFix UI bang viec voi key ${fakeKey}\n</USER_REQUEST>`,
  });
  fs.writeFileSync(path.join(c1Logs, 'transcript.jsonl'), `${bigSysLine}\n${userLine}\n`, 'utf8');

  // Chat 2: Subagent worker chat (should sort after user chats)
  const c2 = '22222222-aaaa-bbbb-cccc-222222222222';
  fs.writeFileSync(path.join(convDir, `${c2}.db`), 'sqlite', 'utf8');
  const c2Logs = path.join(brainDir, c2, '.system_generated', 'logs');
  fs.mkdirSync(c2Logs, { recursive: true });
  fs.writeFileSync(
    path.join(c2Logs, 'transcript.jsonl'),
    JSON.stringify({ type: 'SYSTEM_MESSAGE', content: '<original_task>\nWorker task\n</original_task>' }) + '\n',
    'utf8'
  );

  const list = swarm.listAgConversations(convDir, brainDir, 20);
  assert.strictEqual(list.length, 2);
  assert.strictEqual(list[0].convId, c1);
  assert.strictEqual(list[0].isSubagent, false);
  assert.match(list[0].title, /Fix UI bang viec/);
  assert.ok(!list[0].title.includes(fakeKey), 'Secret token in preview title must be redacted');
  assert.strictEqual(list[1].convId, c2);
  assert.strictEqual(list[1].isSubagent, true);
});

test('dual parallel accounts: 2 Antigravity (Gemini) accounts and 2 Codex accounts validate and generate parallel prompts', async () => {
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dual-proj-'));
  const payload = {
    capturedAt: new Date().toISOString(),
    models: [
      { id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)', quotaRemaining: '80%' },
    ],
  };

  // Save AG Slot #2 (isolated window ag-profile) + Codex Slot #2 (isolated CODEX_HOME) + Google Cloud ADC
  const agSlot2 = store.upsertNick({
    id: 'ag-slot-2',
    label: 'Antigravity #2 (Song song)',
    provider: 'antigravity',
    authMode: 'ag-profile',
  });
  const cxSlot2 = store.upsertNick({
    id: 'codex-slot-2',
    label: 'Codex #2 (Song song)',
    provider: 'codex',
    authMode: 'codex-home',
  });
  const adcSlot = store.upsertNick({
    id: 'ag-adc-2',
    label: 'Gemini #2 ADC',
    provider: 'antigravity',
    authMode: 'ag-adc',
    gcpProject: 'demo-project-2',
  });
  fs.mkdirSync(adcSlot.profileDir, { recursive: true });
  fs.writeFileSync(path.join(adcSlot.profileDir, 'application_default_credentials.json'), '{}', 'utf8');

  // Legacy 'default' authMode normalizes cleanly to 'ag-default', 'codex' normalizes to 'gpt', and built-in 'codex-default' cannot be deleted
  assert.strictEqual(cxSlot2.provider, 'gpt');
  const migrated = store.upsertNick({ id: 'legacy-ag', label: 'Legacy', authMode: 'default' });
  assert.strictEqual(migrated.authMode, 'ag-default');
  assert.throws(() => store.deleteNick('codex-default'), /codex-default|mặc định/i);

  const cat = await status.resolveNickCatalog(store.loadNicks(), payload, {
    agDefaultLoggedIn: true,
    codexDefaultLoggedIn: true,
    checkAgProfileLogin: async (dir) => dir === agSlot2.profileDir,
    checkCodexLogin: async (dir) => dir === cxSlot2.profileDir,
    checkAdcQuota: async () => null,
  });

  const ag1 = cat.find((n) => n.id === 'ag-default');
  const ag2 = cat.find((n) => n.id === 'ag-slot-2');
  const agAdc2 = cat.find((n) => n.id === 'ag-adc-2');
  const cx1 = cat.find((n) => n.id === 'codex-default');
  const cx2 = cat.find((n) => n.id === 'codex-slot-2');

  assert.ok(ag1 && ag1.canPin, 'Antigravity #1 pinnable');
  assert.ok(ag2 && ag2.canPin, 'Antigravity #2 (ag-profile) pinnable');
  assert.ok(agAdc2 && agAdc2.canPin, 'Gemini #2 (ag-adc) pinnable');
  assert.ok(cx1 && cx1.canPin && cx1.provider === 'gpt', 'GPT · Codex #1 (codex-default) pinnable');
  assert.ok(cx2 && cx2.canPin && cx2.provider === 'gpt', 'GPT · Codex #2 (codex-home) pinnable');

  // 1) Parallel 2 Codex accounts in the same task
  const dualCodexTask = store.normalizeTask({
    title: 'Song song 2 acc Codex',
    project: projDir,
    conversationId: 'conv-existing-12345678',
    chatMode: 'existing',
    agents: [
      { name: 'cx-one', nickId: 'codex-default', model: cx1.availableModels[0].id, mission: 'Backend module' },
      { name: 'cx-two', nickId: 'codex-slot-2', model: cx2.availableModels[0].id, mission: 'Frontend module' },
    ],
  });
  const vCx = store.validateTask(dualCodexTask, null, cat);
  assert.strictEqual(vCx.ok, true, vCx.errors.join('; '));
  const cxPrompt = prompt.buildTaskPrompt(dualCodexTask, 'models.json', cat);
  assert.match(cxPrompt, /"launchMechanism":\s*"codex_cli_default"/);
  assert.match(cxPrompt, /"launchMechanism":\s*"codex_cli_isolated"/);
  assert.match(cxPrompt, /CODEX_HOME=/);
  assert.match(cxPrompt, /conv-existing-12345678/);

  // 2) Parallel 2 Antigravity (Gemini) accounts in the same task + split prompt for AG #2
  const dualAgTask = store.normalizeTask({
    title: 'Song song 2 acc Antigravity',
    project: projDir,
    agents: [
      { name: 'gem-one', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Core logic' },
      { name: 'gem-two', nickId: 'ag-slot-2', model: 'gemini-4-hydrogen-high', mission: 'UI polish' },
    ],
  });
  const vAg = store.validateTask(dualAgTask, null, cat);
  assert.strictEqual(vAg.ok, true, vAg.errors.join('; '));
  const agPrompt = prompt.buildTaskPrompt(dualAgTask, 'models.json', cat);
  assert.match(agPrompt, /"launchMechanism":\s*"swarm_worker"/);
  assert.match(agPrompt, /"launchMechanism":\s*"ag_isolated_instance"/);

  const ag2OnlyPrompt = prompt.buildSecondaryAgPrompt(dualAgTask, 'models.json', cat);
  assert.ok(ag2OnlyPrompt && ag2OnlyPrompt.includes('@gem-two'));
  assert.ok(!ag2OnlyPrompt.includes('@gem-one'));

  // 3) Resilient Copy Prompt generation on draft task with blank title & blank mission
  const draftPrompt = prompt.buildTaskPrompt(
    { title: '', project: projDir, goal: 'Test nhanh copy prompt', agents: [{ name: 'a1', model: 'gemini-4-hydrogen-high', mission: '' }] },
    'models.json',
    cat
  );
  assert.match(draftPrompt, /Dùng \/swarm cho việc "Việc mới"/);
  assert.doesNotMatch(draftPrompt, /undefined/);
});
