'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

if (!process.env.AGY_TEAM_DATA) {
  process.env.AGY_TEAM_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-team-office-test-'));
}

const {
  collectOfficeAgentsSnapshot,
  buildScreenFrameForAgent,
  buildAnsiSnapshotForAgent,
  createOfficeBridge,
  RGB_FLAG,
} = require('../src/providers/office-bridge');
const { installOfficeInputGuard, buildOfficeInputBootstrapScript } = require('../src/office-preload');
const { registerIpc } = require('../src/ipc/register-ipc');

test('collectOfficeAgentsSnapshot combines swarm workers and running tasks, deduplicates handles, maps actions, keeps sticky desks, and redacts secrets', () => {
  const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-office-brain-'));
  const swarmDir = path.join(tmpBrain, 'conv-main-swarm', '.system_generated', 'swarm');
  const w1Logs = path.join(tmpBrain, 'conv-w1', '.system_generated', 'logs');
  const w2Logs = path.join(tmpBrain, 'conv-w2', '.system_generated', 'logs');
  fs.mkdirSync(swarmDir, { recursive: true });
  fs.mkdirSync(w1Logs, { recursive: true });
  fs.mkdirSync(w2Logs, { recursive: true });

  const sampleSecret = 's' + 'k-proj-' + 'Z'.repeat(24);
  const sampleWinPath = ['C:', 'Users', 'alice_dev', 'repo', 'src', 'app.js'].join('\\');

  fs.writeFileSync(
    path.join(swarmDir, 'members.json'),
    JSON.stringify({
      title: 'Office Live Sync Test',
      members: {
        coordinator: { role: 'coordinator', model: 'gemini-4-hydrogen-high', phase: 'RUNNING', wake_mode: 'working' },
        'gemini-1': { role: 'worker', conversation_id: 'conv-w1', applied_model: 'gemini-4-carbon-high', phase: 'RUNNING', wake_mode: 'working' },
        'claude-2': { role: 'worker', conversation_id: 'conv-w2', applied_model: 'claude-opus-5.5-high', phase: 'RUNNING', wake_mode: 'working' },
      },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(swarmDir, 'board.jsonl'),
    JSON.stringify({ seq: 1, agent: 'gemini-1', text: `Editing ${sampleWinPath} with ${sampleSecret}` }) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(w1Logs, 'transcript.jsonl'),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 2,
      model: 'gemini-4-carbon-high',
      thought: `Fixing ${sampleWinPath}`,
      tool_calls: [{ name: 'edit_file', args: { Path: sampleWinPath } }],
    }) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(w2Logs, 'transcript.jsonl'),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 3,
      model: 'claude-opus-5.5-high',
      thought: 'Searching web docs',
      tool_calls: [{ name: 'read_file', args: { Path: 'README.md' } }],
    }) + '\n',
    'utf8'
  );

  const mockStore = {
    loadTasks: () => [
      {
        id: 'task-run-1',
        title: 'Build Office Bridge',
        goal: 'Render active workers at desks',
        status: 'running',
        runStartedAt: new Date().toISOString(),
        agents: [
          { name: 'gemini-1', model: 'gemini-4-carbon-high', mission: 'Backend bridge sync' },
          { name: 'codex-qa', nickId: 'codex-default', model: 'gpt-5.3-codex', mission: 'Run verification tests' },
        ],
        secondarySessions: [
          { nickId: 'codex-default', agentNames: ['codex-qa'], pushed: true, runState: 'RUN_STATE_RUNNING' },
        ],
      },
      {
        id: 'task-todo-1',
        title: 'Queued Task',
        status: 'todo',
        agents: [{ name: 'idle-agent', model: 'gemini-4-flash' }],
      },
    ],
  };

  const seatMap = new Map();
  const createdAtMap = new Map();
  const recentDoneMap = new Map();

  const snap1 = collectOfficeAgentsSnapshot({
    storeImpl: mockStore,
    brainRoot: tmpBrain,
    seatMap,
    createdAtMap,
    recentDoneMap,
  });

  // 3 swarm members + 1 unique task agent (gemini-1 deduplicated, todo task excluded)
  assert.strictEqual(snap1.totalCount, 4);
  assert.strictEqual(snap1.activeCount, 4);
  assert.strictEqual(snap1.swarmTitle, 'Office Live Sync Test');

  const g1 = snap1.workers.find((w) => w.name === '@gemini-1');
  const c2 = snap1.workers.find((w) => w.name === '@claude-2');
  const qa = snap1.workers.find((w) => w.name === '@codex-qa');
  assert.ok(g1 && c2 && qa);
  assert.ok(g1.id.startsWith('agy-swarm-'));
  assert.strictEqual(g1.status, 'working');
  assert.strictEqual(g1.action, 'edit');
  assert.ok(!JSON.stringify(g1).includes('alice_dev'));
  assert.ok(!JSON.stringify(g1).includes(sampleSecret));

  assert.strictEqual(c2.provider, 'claude');
  assert.strictEqual(c2.model, 'opus');
  assert.strictEqual(c2.action, 'read');

  assert.strictEqual(qa.provider, 'codex');
  assert.strictEqual(qa.model, 'gpt-5.3-codex');
  assert.ok(qa.id.startsWith('agy-task-'));

  assert.ok(g1.screen && g1.screen.full === true && Object.keys(g1.screen.lines).length === 16);
  assert.ok(g1.screen.lines[0][0][1] >= RGB_FLAG);
  assert.match(g1.ansiSnapshot, /@gemini-1/);

  // Sticky desk assignments preserved across subsequent polls
  const snap2 = collectOfficeAgentsSnapshot({
    storeImpl: mockStore,
    brainRoot: tmpBrain,
    seatMap,
    createdAtMap,
    recentDoneMap,
  });
  for (const w1 of snap1.workers) {
    const w2 = snap2.workers.find((x) => x.id === w1.id);
    assert.ok(w2);
    assert.strictEqual(w2.deskId, w1.deskId);
  }
});

test('installOfficeInputGuard seeds profile look, syncs agy-* workers without desk collisions, re-applies on floor switch, and handles worker.attach/kill locally', () => {
  const storageMap = new Map();
  const dispatchedLocal = [];
  const appliedMsgs = [];
  const forwardedToSocket = [];
  const floorHandlers = new Set();

  const mockStore = {
    floor: 'floor-1',
    workers: new Map([
      ['native-1', { id: 'native-1', deskId: 'desk-1', name: 'Mochi', status: 'working' }],
    ]),
    on(evt, fn) {
      if (evt === 'floor') floorHandlers.add(fn);
      return () => floorHandlers.delete(fn);
    },
    apply(msg) {
      appliedMsgs.push(msg);
      if (msg.t === 'worker.update') mockStore.workers.set(msg.worker.id, msg.worker);
      else if (msg.t === 'worker.remove') mockStore.workers.delete(msg.workerId);
    },
  };

  const mockNet = {
    handlers: [(msg) => dispatchedLocal.push(msg)],
    send(msg) {
      forwardedToSocket.push(msg);
    },
  };

  const win = {
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
    },
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
    },
    document: { hidden: false, addEventListener: () => {}, getElementById: () => null },
    addEventListener: () => {},
    setTimeout,
    clearTimeout,
    __office: {
      store: mockStore,
      net: mockNet,
      player: {
        pos: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
        view: 'first',
        setView(v) { this.view = v; },
      },
    },
  };

  const scriptStr = buildOfficeInputBootstrapScript({ mouseMode: 'drag', lowLag: true });
  assert.match(scriptStr, /ensureOfficeReadyProfile/);

  const api = installOfficeInputGuard(win, { mouseMode: 'drag', lowLag: true });
  const seededProfile = JSON.parse(storageMap.get('agent-office.profile'));
  assert.ok(seededProfile && seededProfile.look && Number.isInteger(seededProfile.look.skin));
  assert.strictEqual(storageMap.get('agent-office.lite-declined'), '1');

  const frame = buildScreenFrameForAgent({
    name: '@gemini-1',
    modelDisplay: 'Gemini Carbon',
    status: 'working',
    badge: 'ĐANG CÀY',
    taskTitle: 'Demo task',
    activity: 'Editing code',
  });
  const ansi = buildAnsiSnapshotForAgent({
    name: '@gemini-1',
    role: 'Swarm Worker',
    modelDisplay: 'Gemini Carbon',
    status: 'working',
    taskTitle: 'Demo task',
  });

  const ok = api.syncAgents({
    activeCount: 1,
    totalCount: 1,
    workers: [
      {
        id: 'agy-swarm-gemini-1',
        deskId: 'desk-1', // collides with native-1 -> must auto-shift to desk-2
        name: '@gemini-1',
        color: '#10b981',
        status: 'working',
        createdAt: 12345,
        screen: frame,
        ansiSnapshot: ansi,
      },
    ],
  });
  assert.strictEqual(ok, true);
  assert.strictEqual(api.getSyncedAgentCount(), 1);
  const injected = mockStore.workers.get('agy-swarm-gemini-1');
  assert.ok(injected);
  assert.strictEqual(injected.deskId, 'desk-2');

  // Re-apply automatically if floor welcome resets L.workers
  mockStore.workers.clear();
  for (const fn of floorHandlers) fn();
  return new Promise((resolve) => setTimeout(resolve, 15)).then(() => {
    assert.ok(mockStore.workers.has('agy-swarm-gemini-1'));

    // Intercept worker.attach locally and do NOT send agy-* over real WebSocket
    mockNet.send({ t: 'worker.attach', workerId: 'agy-swarm-gemini-1' });
    mockNet.send({ t: 'worker.attach', workerId: 'native-1' });
    assert.strictEqual(forwardedToSocket.length, 1);
    assert.strictEqual(forwardedToSocket[0].workerId, 'native-1');

    return new Promise((resolve) => setTimeout(resolve, 25)).then(() => {
      assert.ok(dispatchedLocal.some((m) => m.t === 'term.snapshot' && m.workerId === 'agy-swarm-gemini-1' && m.data.includes('@gemini-1')));

      // Removing from snapshot removes from store
      api.syncAgents({ activeCount: 0, totalCount: 0, workers: [] });
      assert.strictEqual(api.getSyncedAgentCount(), 0);
      assert.strictEqual(mockStore.workers.has('agy-swarm-gemini-1'), false);
    });
  });
});

test('createOfficeBridge pushes updates to officeView and registerIpc reports activeAgents in office:status', async () => {
  const sentToOffice = [];
  const pushedToMain = [];
  const bridge = createOfficeBridge({
    store: {
      loadTasks: () => [
        {
          id: 't1',
          title: 'Active Task',
          status: 'running',
          agents: [{ name: 'worker-alpha', model: 'gemini-4-carbon-high', mission: 'Test bridge' }],
        },
      ],
    },
    agentFeed: {
      collectLiveAgents: () => ({ swarmTitle: '', agents: [] }),
      redact: (s) => s,
    },
    getOfficeView: () => ({
      webContents: {
        isDestroyed: () => false,
        getURL: () => 'http://localhost:4600/',
        send: (ch, data) => sentToOffice.push({ ch, data }),
      },
    }),
    isOfficeOrigin: (u) => String(u).startsWith('http://localhost:4600'),
    onSync: (summary) => pushedToMain.push(summary),
  });

  const snap = bridge.syncNow();
  assert.strictEqual(snap.activeCount, 1);
  assert.strictEqual(sentToOffice.length, 1);
  assert.strictEqual(sentToOffice[0].ch, 'office:agents');
  assert.strictEqual(pushedToMain.length, 1);
  assert.strictEqual(pushedToMain[0].activeCount, 1);

  const handlers = new Map();
  const rendererPath = path.resolve(__dirname, '..', 'src', 'renderer', 'index.html');
  const mainFrame = { url: pathToFileURL(rendererPath).href };
  const win = {
    isDestroyed: () => false,
    webContents: { mainFrame, isDestroyed: () => false, send: () => {} },
  };
  const dispose = registerIpc({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    clipboard: { writeText: () => {}, clear: () => {} },
    shell: { openExternal: () => {} },
    getMainWin: () => win,
    officeBridge: bridge,
    officeFloor: () => os.tmpdir(),
    officeMouseMode: () => 'drag',
    officeLowLag: () => true,
    eventBus: { bus: new EventEmitter() },
    expectedRendererPath: rendererPath.toLowerCase(),
  });

  try {
    const st = await handlers.get('office:status')({ sender: win.webContents, senderFrame: mainFrame });
    assert.strictEqual(st.activeAgents, 1);
    assert.strictEqual(st.bridgedTotal, 1);
  } finally {
    dispose();
  }
});
