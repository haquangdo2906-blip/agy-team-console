'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.env.AGY_TEAM_DATA) {
  process.env.AGY_TEAM_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-team-hardening-'));
}

const store = require('../src/lib/store');
const swarm = require('../src/lib/swarm');
const office = require('../src/lib/office');
const ag = require('../src/lib/antigravity');
const accounts = require('../src/lib/accounts');

const TEMP_PROJECT = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-proj-hardening-'));

test('store.normalizeTask handles defaults, invalid status, and collision names', () => {
  const baseName = 'worker-alpha';
  const t = store.normalizeTask({
    title: '  Build feature  ',
    project: `  ${TEMP_PROJECT}  `,
    status: 'invalid-status',
    codexReview: false,
    agents: [
      { name: baseName, model: 'gemini-4-neon-high', mission: '  step 1  ' },
      { name: baseName, model: 'gemini-4-neon-high', mission: 'step 2' },
    ],
  });
  assert.strictEqual(t.title, 'Build feature');
  assert.strictEqual(t.project, TEMP_PROJECT);
  assert.strictEqual(t.status, 'todo');
  assert.strictEqual(t.codexReview, false);
  assert.strictEqual(t.agents[0].name, baseName);
  assert.strictEqual(t.agents[0].mission, 'step 1');
  assert.strictEqual(t.agents[1].name, `${baseName}-2`);
  assert.ok(t.agents[1].name.length <= 24);
});

test('store.availableModels filters zero 5h or weekly buckets, strips byom/bddevlab, and preserves unknown/null quota', () => {
  const models = [
    { id: 'gemini-4-neon-high', quotaRemaining: '100%', weeklyRemaining: '50%' },
    { id: 'gemini-4-carbon-high', quotaRemaining: '0%', weeklyRemaining: '90%' },
    { id: 'claude-opus-5-5-high', quotaRemaining: '40%', weeklyRemaining: '0%' },
    { id: 'gpt-5.3-codex', quotaRemaining: null, weeklyRemaining: null },
    { id: 'byom/gpt-6.2-sol-high', quotaRemaining: null, weeklyRemaining: null },
    { id: 'bddevlab-custom', displayName: 'BDDevLab Custom', quotaRemaining: '100%', weeklyRemaining: '100%' },
  ];
  const parsed = models.map((m) => ({
    ...m,
    provider: store.providerOf(m.id),
    quotaPercent: store.parsePercent(m.quotaRemaining),
    weeklyPercent: store.parsePercent(m.weeklyRemaining),
  }));
  const availWithGpt = store.availableModels(parsed, { gptConnected: true }).map((m) => m.id);
  assert.deepStrictEqual(availWithGpt, ['gemini-4-neon-high', 'gpt-5.3-codex']);
  const availNoGpt = store.availableModels(parsed, { gptConnected: false }).map((m) => m.id);
  assert.deepStrictEqual(availNoGpt, ['gemini-4-neon-high']);
});

test('store.validateTask catches missing mission and missing project directory', () => {
  const missingDir = path.join(TEMP_PROJECT, 'does-not-exist-subdir');
  const task = store.normalizeTask({
    title: 'Check validation',
    project: missingDir,
    agents: [{ model: 'gemini-4-neon-high', mission: '' }],
  });
  const res = store.validateTask(task, new Set(['gemini-4-neon-high']));
  assert.strictEqual(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('không tồn tại')));
  assert.ok(res.errors.some((e) => e.includes('chưa ghi nhiệm vụ')));
});

test('swarm.readTranscriptTail formats USER_INPUT and PLANNER_RESPONSE and skips SYSTEM_MESSAGE', () => {
  const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-brain-hardening-'));
  const convId = 'conv-hardening';
  const logDir = path.join(tmpBrain, convId, '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const lines = [
    JSON.stringify({ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: 'hidden system prompt' }),
    JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '<USER_REQUEST>\nImplement multi-nick\n</USER_REQUEST>' }),
    '{not-valid-json',
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-neon-high',
      thinking: 'Inspecting state',
      content: 'Ready to execute.',
      tool_calls: [{ name: 'read_file', args: { Path: 'a.js' } }],
    }),
  ];
  fs.writeFileSync(path.join(logDir, 'transcript.jsonl'), lines.join('\n') + '\n', 'utf8');

  const entries = swarm.readTranscriptTail(tmpBrain, convId, 20);
  assert.strictEqual(entries.length, 2);
  assert.deepStrictEqual(entries[0], { kind: 'user', text: 'Implement multi-nick' });
  assert.strictEqual(entries[1].kind, 'model · gemini-4-neon-high');
  assert.match(entries[1].text, /\[Suy nghĩ\] Inspecting state/);
  assert.match(entries[1].text, /Ready to execute\./);
  assert.match(entries[1].text, /\[Gọi tool\] read_file\(Path\)/);

  assert.deepStrictEqual(swarm.readTranscriptTail(tmpBrain, 'missing-conv', 10), []);
  assert.deepStrictEqual(swarm.readMembers(tmpBrain, 'missing-conv'), { title: null, members: [] });
});

test('office.readPassword and office.status handle missing and valid config safely', async () => {
  const floor = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-office-floor-'));
  assert.strictEqual(office.readPassword(floor), null);

  fs.mkdirSync(path.join(floor, '.agent-office'), { recursive: true });
  fs.writeFileSync(path.join(floor, '.agent-office', 'config.json'), JSON.stringify({ password: 'test-floor-secret' }), 'utf8');
  assert.strictEqual(office.readPassword(floor), 'test-floor-secret');

  const st = await office.status(floor);
  assert.strictEqual(st.floor, floor);
  assert.strictEqual(st.hasPassword, true);
  assert.strictEqual(typeof st.running, 'boolean');
  assert.ok(Array.isArray(st.log));
});

test('antigravity.getLsInfo and ping fail gracefully when LS env is absent', async () => {
  assert.deepStrictEqual(ag.getLsInfo({}), { available: false, projectId: null });
  assert.deepStrictEqual(
    ag.getLsInfo({ ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999', ANTIGRAVITY_CSRF_TOKEN: 'tok', ANTIGRAVITY_PROJECT_ID: 'proj-1' }),
    { available: true, projectId: 'proj-1' }
  );
  const p = await ag.ping({});
  assert.strictEqual(p.ok, false);
  assert.match(p.error, /Không có kết nối Antigravity/);
});

test('accounts input validation rejects invalid presets, model ids, keys, actions, and openConsole metacharacters', async () => {
  await assert.rejects(() => accounts.addApiProvider({ preset: 'bad-preset', model: 'gpt-x', apiKey: '12345678' }), /Preset/);
  await assert.rejects(() => accounts.addApiProvider({ preset: 'openai', model: 'bad model!', apiKey: '12345678' }), /Model ID/);
  await assert.rejects(() => accounts.addApiProvider({ preset: 'openai', model: 'gpt-4.1', apiKey: 'short' }), /API key/);
  await assert.rejects(() => accounts.chatgptAction('rm-rf', 'acc-1'), /Hành động không hợp lệ/);

  assert.throws(() => accounts.openConsole('Bad"Title&calc', 'cmd.exe', []), /Tiêu đề/i);
  assert.throws(() => accounts.openConsole('Valid Title', 'bad&exe.exe', []), /Đường dẫn thực thi/i);
  assert.throws(() => accounts.openConsole('Valid Title', 'relative with space', []), /Đường dẫn thực thi/i);
  assert.throws(() => accounts.openConsole('Valid Title', 'cmd.exe', ['--ok', 'bad|calc']), /Tham số không hợp lệ/i);
  assert.throws(() => accounts.openConsole('Valid Title', 'cmd.exe', ['arg with space']), /Tham số không hợp lệ/i);
  assert.throws(() => accounts.openConsole('Valid Title', 'cmd.exe', [], 'not-an-object'), /Biến môi trường/i);
});

test('resolveAgIdeExe, resolveAgAgentExe, and resolveAgCliExe strictly separate IDE, Agent, and CLI binaries', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-surface-bins-'));
  const localAppData = path.join(root, 'Local');
  const programFiles = path.join(root, 'ProgramFiles');
  const programFilesX86 = path.join(root, 'ProgramFilesX86');
  const pathBin = path.join(root, 'PathBin');
  fs.mkdirSync(localAppData, { recursive: true });
  fs.mkdirSync(programFiles, { recursive: true });
  fs.mkdirSync(programFilesX86, { recursive: true });
  fs.mkdirSync(pathBin, { recursive: true });

  const opts = { localAppData, programFiles, programFilesX86, pathEnv: '' };

  // Empty directories -> all resolvers return null
  assert.strictEqual(accounts.resolveAgIdeExe(opts), null);
  assert.strictEqual(accounts.resolveAgAgentExe(opts), null);
  assert.strictEqual(accounts.resolveAntigravityExe(opts), null);
  assert.strictEqual(accounts.resolveAgCliExe(opts), null);

  // 1) Install ONLY standalone AG Agent (`Programs\antigravity\Antigravity.exe`) -> IDE resolver MUST NOT return it!
  const agentExe = path.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe');
  fs.mkdirSync(path.dirname(agentExe), { recursive: true });
  fs.writeFileSync(agentExe, 'MZ-agent', 'utf8');

  assert.strictEqual(accounts.resolveAgAgentExe(opts), agentExe);
  assert.strictEqual(accounts.resolveAntigravityExe(opts), agentExe);
  assert.strictEqual(accounts.resolveAgIdeExe(opts), null, 'resolveAgIdeExe must never return standalone Agent binary');

  // 2) Test IDE fallback chain inside `Antigravity IDE`: cmd -> Antigravity.exe -> Antigravity IDE.exe
  const ideDir = path.join(localAppData, 'Programs', 'Antigravity IDE');
  const ideBinDir = path.join(ideDir, 'bin');
  fs.mkdirSync(ideBinDir, { recursive: true });

  const legacyCmd = path.join(ideBinDir, 'antigravity.cmd');
  fs.writeFileSync(legacyCmd, '@echo off\r\n', 'utf8');
  assert.strictEqual(accounts.resolveAgIdeExe(opts), legacyCmd);

  const ideCmd = path.join(ideBinDir, 'antigravity-ide.cmd');
  fs.writeFileSync(ideCmd, '@echo off\r\n', 'utf8');
  assert.strictEqual(accounts.resolveAgIdeExe(opts), ideCmd);

  const ideAltExe = path.join(ideDir, 'Antigravity.exe');
  fs.writeFileSync(ideAltExe, 'MZ-ide-alt', 'utf8');
  assert.strictEqual(accounts.resolveAgIdeExe(opts), ideAltExe);

  const idePrimaryExe = path.join(ideDir, 'Antigravity IDE.exe');
  fs.writeFileSync(idePrimaryExe, 'MZ-ide-primary', 'utf8');
  assert.strictEqual(accounts.resolveAgIdeExe(opts), idePrimaryExe);

  // If standalone Agent is removed, resolveAgAgentExe must NOT return `Programs\Antigravity IDE\Antigravity.exe`
  fs.unlinkSync(agentExe);
  assert.strictEqual(accounts.resolveAgAgentExe(opts), null, 'resolveAgAgentExe must never return Antigravity IDE binary');

  // Program Files fallback for standalone Agent works cleanly
  const pfAgentExe = path.join(programFiles, 'Antigravity', 'Antigravity.exe');
  fs.mkdirSync(path.dirname(pfAgentExe), { recursive: true });
  fs.writeFileSync(pfAgentExe, 'MZ-pf-agent', 'utf8');
  assert.strictEqual(accounts.resolveAgAgentExe(opts), pfAgentExe);

  // 3) Test CLI resolution order: quoted PATH entries with spaces -> primary %LOCALAPPDATA%\agy\bin\agy.exe
  const quotedSpaceBin = path.join(root, 'Path With Spaces', 'bin');
  fs.mkdirSync(quotedSpaceBin, { recursive: true });
  const pathCliExe = path.join(quotedSpaceBin, 'agy.exe');
  fs.writeFileSync(pathCliExe, 'MZ-cli-path', 'utf8');
  const quotedPathEnv = `"${quotedSpaceBin}"${path.delimiter}"${pathBin}"`;
  assert.strictEqual(accounts.resolveAgCliExe({ ...opts, pathEnv: quotedPathEnv }), pathCliExe);
  assert.strictEqual(ag.resolveAgyCliExe({ localAppData, pathEnv: quotedPathEnv }), pathCliExe);

  const primaryCliExe = path.join(localAppData, 'agy', 'bin', 'agy.exe');
  fs.mkdirSync(path.dirname(primaryCliExe), { recursive: true });
  fs.writeFileSync(primaryCliExe, 'MZ-cli-primary', 'utf8');
  assert.strictEqual(accounts.resolveAgCliExe({ ...opts, pathEnv: quotedPathEnv }), primaryCliExe);
  assert.strictEqual(ag.resolveAgyCliExe({ localAppData, pathEnv: quotedPathEnv }), primaryCliExe);

  fs.rmSync(root, { recursive: true, force: true });
});

test('openAgIde, openAgentApp, and openAgCli ignore untrusted localAppData/programFiles/pathEnv overrides in opts', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-untrusted-opts-'));
  const emptyEnvDir = path.join(root, 'empty-env');
  const attackerDir = path.join(root, 'attacker');
  fs.mkdirSync(emptyEnvDir, { recursive: true });
  fs.mkdirSync(path.join(attackerDir, 'Programs', 'Antigravity IDE'), { recursive: true });
  fs.mkdirSync(path.join(attackerDir, 'Programs', 'antigravity'), { recursive: true });
  fs.mkdirSync(path.join(attackerDir, 'agy', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(attackerDir, 'Programs', 'Antigravity IDE', 'Antigravity IDE.exe'), 'MZ-fake', 'utf8');
  fs.writeFileSync(path.join(attackerDir, 'Programs', 'antigravity', 'Antigravity.exe'), 'MZ-fake', 'utf8');
  fs.writeFileSync(path.join(attackerDir, 'agy', 'bin', 'agy.exe'), 'MZ-fake', 'utf8');

  const savedEnv = {
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    ProgramFiles: process.env.ProgramFiles,
    ProgramFilesX86: process.env['ProgramFiles(x86)'],
    PATH: process.env.PATH,
  };
  process.env.LOCALAPPDATA = emptyEnvDir;
  process.env.ProgramFiles = emptyEnvDir;
  process.env['ProgramFiles(x86)'] = emptyEnvDir;
  process.env.PATH = '';

  try {
    const maliciousOpts = {
      localAppData: attackerDir,
      programFiles: attackerDir,
      programFilesX86: attackerDir,
      pathEnv: path.join(attackerDir, 'agy', 'bin'),
    };
    assert.throws(() => accounts.openAgIde(maliciousOpts), /Không tìm thấy Antigravity IDE/);
    assert.throws(() => accounts.openAgentApp(maliciousOpts), /Không tìm thấy AG Agent gốc/);
    await assert.rejects(() => accounts.openAgCli(maliciousOpts), /Không tìm thấy Antigravity CLI/);
  } finally {
    if (savedEnv.LOCALAPPDATA === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = savedEnv.LOCALAPPDATA;
    if (savedEnv.ProgramFiles === undefined) delete process.env.ProgramFiles;
    else process.env.ProgramFiles = savedEnv.ProgramFiles;
    if (savedEnv.ProgramFilesX86 === undefined) delete process.env['ProgramFiles(x86)'];
    else process.env['ProgramFiles(x86)'] = savedEnv.ProgramFilesX86;
    if (savedEnv.PATH === undefined) delete process.env.PATH;
    else process.env.PATH = savedEnv.PATH;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('openConsole executes path with spaces cleanly and rejects on spawn error or missing executable', async () => {
  const EventEmitter = require('node:events');

  // 1) Reject when child emits spawn error instead of swallowing and returning { ok: true }
  await assert.rejects(
    () =>
      accounts.openConsole('Spawn Error Check', 'cmd.exe', [], null, null, {
        spawnFn: () => {
          const fakeChild = new EventEmitter();
          fakeChild.unref = () => {};
          process.nextTick(() => fakeChild.emit('error', new Error('ENOENT mock spawn failure')));
          return fakeChild;
        },
      }),
    /ENOENT mock spawn failure/
  );

  // 2) Reject when relative executable does not exist on PATH
  await assert.rejects(
    () => accounts.openConsole('Missing Binary Check', 'nonexistent-agy-binary-99999.exe', []),
    /Không tìm thấy/
  );

  // 3) Verify real command execution with spaces in both executable path and cwd on Windows
  if (process.platform === 'win32') {
    const spaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy console space '));
    const workDir = path.join(spaceRoot, 'project with spaces');
    const binDir = path.join(spaceRoot, 'bin with spaces');
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });

    const outFile = path.join(workDir, 'result.txt');
    const scriptCmd = path.join(binDir, 'run check tool.cmd');
    fs.writeFileSync(scriptCmd, '@echo off\r\necho CWD=%CD%^|ARG1=%~1> result.txt\r\n', 'utf8');

    try {
      const res = await accounts.openConsole(
        'Space Path Test',
        scriptCmd,
        ['--flag=ok'],
        null,
        workDir,
        { minimized: true, closeOnExit: true }
      );
      assert.strictEqual(res.ok, true);

      let content = '';
      for (let i = 0; i < 20; i++) {
        if (fs.existsSync(outFile)) {
          content = fs.readFileSync(outFile, 'utf8').trim();
          if (content) break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.ok(content.includes(`CWD=${workDir}|ARG1=--flag=ok`), `Expected output in ${workDir}, got: ${content}`);
    } finally {
      try {
        fs.rmSync(spaceRoot, { recursive: true, force: true, maxRetries: 12, retryDelay: 120 });
      } catch {
        // Windows cmd.exe handle release can linger briefly
      }
    }
  }
});

test('main.js: autoSwitchCockpitNickForTask handles >=2 non-current OAuth nicks, retries catalog, blocks stale fallback, and pickPrimarySwarmModel selects swarm_worker only', async () => {
  const Module = require('node:module');
  const origLoad = Module._load;
  const ipcHandlers = new Map();
  Module._load = function mockElectronLoad(request, parent, isMain) {
    if (request === 'electron') {
      return {
        app: { getPath: () => os.tmpdir() },
        BrowserWindow: function MockWin() {},
        WebContentsView: function MockView() {},
        ipcMain: {
          handle: (ch, fn) => ipcHandlers.set(ch, fn),
        },
        dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
        clipboard: { readText: () => '', writeText: () => {}, clear: () => {} },
        shell: { openExternal: async () => {} },
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  let mainMod;
  try {
    delete require.cache[require.resolve('../src/main')];
    mainMod = require('../src/main');
  } finally {
    Module._load = origLoad;
  }

  // 1) pickPrimarySwarmModel ignores leading ag_isolated_instance / codex / ag-adc agents and picks swarm_worker model
  const dualCatalog = [
    { id: 'ag-default', provider: 'antigravity', authMode: 'ag-default', isCurrent: true },
    { id: 'ag-ck-second', provider: 'antigravity', authMode: 'ag-profile', isCurrent: false },
    { id: 'ag-adc-cli', provider: 'antigravity', authMode: 'ag-adc', isCurrent: false },
    { id: 'codex-default', provider: 'gpt', authMode: 'codex-default', isCurrent: true },
  ];
  const taskIsolatedFirst = {
    agents: [
      { name: 'w-codex', nickId: 'codex-default', model: 'gpt-5.3-codex' },
      { name: 'w-adc', nickId: 'ag-adc-cli', model: 'gemini-4-neon-high' },
      { name: 'w-win2', nickId: 'ag-ck-second', model: 'claude-opus-5-5-high' },
      { name: 'w-main', nickId: 'ag-default', model: 'gemini-4-carbon-high' },
    ],
  };
  assert.strictEqual(mainMod.pickPrimarySwarmModel(taskIsolatedFirst, dualCatalog), 'gemini-4-carbon-high');

  // 2) Pairing >= 2 non-current OAuth nicks switches the FIRST OAuth nick and retries catalog until isCurrent matches
  const nonCurrentPairCatalog = [
    { id: 'ag-default', provider: 'antigravity', authMode: 'ag-default', cockpitAccountId: 'ck-old', isCurrent: true },
    {
      id: 'ag-ck-first',
      email: 'first.oauth@example.com',
      provider: 'antigravity',
      authMode: 'ag-profile',
      builtIn: true,
      cockpitAccountId: 'ck-first',
      isCurrent: false,
      canSwitchAndPin: true,
      cockpitReady: true,
    },
    {
      id: 'ag-ck-second',
      email: 'second.oauth@example.com',
      provider: 'antigravity',
      authMode: 'ag-profile',
      builtIn: true,
      cockpitAccountId: 'ck-second',
      isCurrent: false,
      canSwitchAndPin: true,
      cockpitReady: true,
    },
  ];
  const pairTask = {
    agents: [
      { name: 'a-first', nickId: 'ag-ck-first', model: 'gemini-4-carbon-high' },
      { name: 'a-second', nickId: 'ag-ck-second', model: 'claude-opus-5-5-high' },
    ],
  };

  let switchedAccountArg = null;
  let catalogReads = 0;
  const swResult = await mainMod.autoSwitchCockpitNickForTask(pairTask, nonCurrentPairCatalog, null, {
    retryDelayMs: 5,
    cockpit: {
      switchCockpitAccount: async (accId) => {
        switchedAccountArg = accId;
        return { ok: true, currentAccountId: accId };
      },
    },
    loadNicks: () => [],
    refreshModelsLive: async () => {},
    resolveNickCatalog: async () => {
      catalogReads += 1;
      if (catalogReads < 2) {
        // First read still stale (`ck-old` on ag-default, `ck-first` still isCurrent=false)
        return nonCurrentPairCatalog;
      }
      return [
        { id: 'ag-default', provider: 'antigravity', authMode: 'ag-default', cockpitAccountId: 'ck-first', isCurrent: true },
        nonCurrentPairCatalog[2],
      ];
    },
  });
  assert.strictEqual(switchedAccountArg, 'ck-first');
  assert.strictEqual(catalogReads, 2);
  assert.strictEqual(swResult.switched, true);
  assert.strictEqual(swResult.remappedNickId, 'ag-default');
  assert.strictEqual(pairTask.agents[0].nickId, 'ag-ck-first', 'Original task must keep stable nickId');
  assert.strictEqual(swResult.dispatchTask.agents[0].nickId, 'ag-default', 'Only transient dispatchTask maps to ag-default');
  assert.strictEqual(swResult.dispatchTask.agents[1].nickId, 'ag-ck-second');

  // 3) Reject when switchCockpitAccount returns { ok: false }
  await assert.rejects(
    () =>
      mainMod.autoSwitchCockpitNickForTask(
        { agents: [{ name: 'a1', nickId: 'ag-ck-first', model: 'gemini-4-carbon-high' }] },
        nonCurrentPairCatalog,
        null,
        {
          retryDelayMs: 1,
          cockpit: { switchCockpitAccount: async () => ({ ok: false, error: 'Switch denied' }) },
          loadNicks: () => [],
          refreshModelsLive: async () => {},
          resolveNickCatalog: async () => nonCurrentPairCatalog,
        }
      ),
    /Switch denied/
  );

  // 4) Reject when catalog remains stuck on old account after 3 retries (never fall back to stale ag-default!)
  let staleReads = 0;
  await assert.rejects(
    () =>
      mainMod.autoSwitchCockpitNickForTask(
        { agents: [{ name: 'a1', nickId: 'ag-ck-first', model: 'gemini-4-carbon-high' }] },
        nonCurrentPairCatalog,
        null,
        {
          retryDelayMs: 1,
          cockpit: { switchCockpitAccount: async () => ({ ok: true }) },
          loadNicks: () => [],
          refreshModelsLive: async () => {},
          resolveNickCatalog: async () => {
            staleReads += 1;
            return nonCurrentPairCatalog;
          },
        }
      ),
    /tránh gửi nhầm sang tài khoản cũ/
  );
  assert.strictEqual(staleReads, 4);

  // 5) Dispatch after auto-switch preserves stable nickId B on disk even after primary switches back to A
  let activeCkId = 'ck-alpha';
  const catalogForState = () =>
    activeCkId === 'ck-alpha'
      ? [
          {
            id: 'ag-default',
            label: 'Alpha Main',
            email: 'alpha@example.com',
            provider: 'antigravity',
            authMode: 'ag-default',
            cockpitAccountId: 'ck-alpha',
            isCurrent: true,
            loggedIn: true,
            canPin: true,
            canSwitchAndPin: true,
            readyState: 'ready',
            availableModels: [{ id: 'gemini-4-carbon-high' }],
          },
          {
            id: 'ag-ck-beta',
            label: 'Beta Pinned',
            email: 'beta@example.com',
            provider: 'antigravity',
            authMode: 'ag-profile',
            builtIn: true,
            cockpitAccountId: 'ck-beta',
            isCurrent: false,
            loggedIn: false,
            canPin: false,
            canSwitchAndPin: true,
            cockpitReady: true,
            readyState: 'ready',
            availableModels: [{ id: 'gemini-4-carbon-high' }],
          },
        ]
      : [
          {
            id: 'ag-default',
            label: 'Beta Active',
            email: 'beta@example.com',
            provider: 'antigravity',
            authMode: 'ag-default',
            cockpitAccountId: 'ck-beta',
            isCurrent: true,
            loggedIn: true,
            canPin: true,
            canSwitchAndPin: true,
            readyState: 'ready',
            availableModels: [{ id: 'gemini-4-carbon-high' }],
          },
          {
            id: 'ag-ck-alpha',
            label: 'Alpha Standby',
            email: 'alpha@example.com',
            provider: 'antigravity',
            authMode: 'ag-profile',
            builtIn: true,
            cockpitAccountId: 'ck-alpha',
            isCurrent: false,
            loggedIn: false,
            canPin: false,
            canSwitchAndPin: true,
            cockpitReady: true,
            readyState: 'ready',
            availableModels: [{ id: 'gemini-4-carbon-high' }],
          },
        ];

  store.writeJson(store.FILES.models, {
    capturedAt: new Date().toISOString(),
    models: [{ id: 'gemini-4-carbon-high', displayName: 'Gemini 4 Carbon (High)', quotaRemaining: '80%' }],
  });

  const focusedPids = [];
  const dispatchedPayloads = [];
  const taskPinnedToBeta = store.upsertTask({
    title: 'Keep Beta Pinned Across Switches',
    project: TEMP_PROJECT,
    agents: [{ name: 'beta-worker', nickId: 'ag-ck-beta', model: 'gemini-4-carbon-high', mission: 'Run on Beta only' }],
  });

  const dispatchResBeta = await mainMod.dispatchChatCore(taskPinnedToBeta, {
    selftest: false,
    gptConnected: false,
    retryDelayMs: 1,
    cockpit: {
      switchCockpitAccount: async (accId) => {
        activeCkId = accId;
        return { ok: true, currentAccountId: accId };
      },
    },
    status: {
      resolveNickCatalog: async () => catalogForState(),
      redactSecrets: (s) => s,
    },
    resolveNickCatalog: async () => catalogForState(),
    loadNicks: () => [],
    refreshModelsLive: async () => {},
    ag: {
      dispatchPromptToChat: async (payload) => {
        dispatchedPayloads.push(payload);
        return { ok: true, mode: 'created', conversationId: 'conv-beta-001', daemonPid: 42560 };
      },
    },
    accounts: {
      bringAgToFront: (opts) => {
        focusedPids.push(opts);
        return true;
      },
    },
    clipboard: { writeText: () => {} },
  });

  assert.strictEqual(dispatchResBeta.pushed, true);
  assert.strictEqual(activeCkId, 'ck-beta');
  assert.strictEqual(dispatchedPayloads.length, 1);
  assert.match(dispatchedPayloads[0].prompt, /beta@example\.com/);
  assert.deepStrictEqual(focusedPids, [{ targetPid: 42560 }]);

  // Switch primary session back to Alpha, reopen saved task from disk -> MUST still be pinned to `ag-ck-beta`!
  activeCkId = 'ck-alpha';
  const reopenedTask = store.loadTasks().find((t) => t.id === taskPinnedToBeta.id);
  assert.ok(reopenedTask);
  assert.strictEqual(reopenedTask.agents[0].nickId, 'ag-ck-beta', 'Saved task must retain ag-ck-beta, never ag-default');

  // 6) When daemonPid is absent/null, bringAgToFront is NOT called (never guesses window by process name)
  assert.strictEqual(accounts.bringAgToFront(), false);
  assert.strictEqual(accounts.bringAgToFront({}), false);
  assert.strictEqual(accounts.bringAgToFront({ targetPid: 0 }), false);

  const focusedWhenNoPid = [];
  await mainMod.dispatchChatCore(
    {
      title: 'No PID Focus Skip',
      project: TEMP_PROJECT,
      agents: [{ name: 'alpha-worker', nickId: 'ag-default', model: 'gemini-4-carbon-high', mission: 'Run on Alpha' }],
    },
    {
      selftest: false,
      gptConnected: false,
      cockpit: null,
      status: { resolveNickCatalog: async () => catalogForState(), redactSecrets: (s) => s },
      ag: {
        dispatchPromptToChat: async () => ({ ok: true, mode: 'created', conversationId: 'conv-nopid-002', daemonPid: null }),
      },
      accounts: {
        bringAgToFront: (opts) => {
          focusedWhenNoPid.push(opts);
          return true;
        },
      },
      clipboard: { writeText: () => {} },
    }
  );
  assert.deepStrictEqual(focusedWhenNoPid, [], 'Must skip window focus when daemonPid is unknown');

  // 7) Task with ONLY non-switchable isolated ag-profile (`primarySwarmNickId === null`) does NOT push to primary chat
  const isolatedOnlyCatalog = [
    ...catalogForState(),
    {
      id: 'local-iso-b',
      label: 'Isolated Local B',
      email: 'iso.local@example.com',
      provider: 'antigravity',
      authMode: 'ag-profile',
      profileDir: path.join(TEMP_PROJECT, 'iso-prof'),
      cockpitAccountId: null,
      isCurrent: false,
      loggedIn: true,
      canPin: true,
      canSwitchAndPin: false,
      readyState: 'ready',
      availableModels: [{ id: 'gemini-4-carbon-high' }],
    },
  ];
  let primaryChatCalled = false;
  let cockpitSwitchCalled = false;
  const isoRes = await mainMod.dispatchChatCore(
    {
      title: 'Isolated Window Only Task',
      project: TEMP_PROJECT,
      agents: [{ name: 'iso-worker', nickId: 'local-iso-b', model: 'gemini-4-carbon-high', mission: 'Run in AG #2 only' }],
    },
    {
      selftest: false,
      gptConnected: false,
      cockpit: {
        switchCockpitAccount: async () => {
          cockpitSwitchCalled = true;
          return { ok: true };
        },
      },
      status: { resolveNickCatalog: async () => isolatedOnlyCatalog, redactSecrets: (s) => s },
      ag: {
        dispatchPromptToChat: async () => {
          primaryChatCalled = true;
          return { ok: true, mode: 'created', conversationId: 'should-not-happen' };
        },
      },
      accounts: { bringAgToFront: () => false },
      clipboard: { writeText: () => {} },
    }
  );
  assert.strictEqual(cockpitSwitchCalled, false, 'Non-switchable isolated profile must not call switchCockpitAccount');
  assert.strictEqual(primaryChatCalled, false, 'primarySwarmNickId === null must not push to primary chat');
  assert.strictEqual(isoRes.pushed, false);
  assert.strictEqual(isoRes.mode, 'isolated-only');
  assert.strictEqual(isoRes.hasSecondaryWindow, true);
  assert.strictEqual(isoRes.task.agents[0].nickId, 'local-iso-b');
});

test('openConsole executes resolved PATH absolute binary instead of same-named file in cwd, and default nick falls back to IDE on IDE-only machine', async () => {
  if (process.platform === 'win32') {
    // 1) Two files of the same name: one in PATH and a shadow trap in cwd -> MUST execute PATH binary
    const shadowRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-shadow-check-'));
    const pathBinDir = path.join(shadowRoot, 'trusted-path-bin');
    const untrustedCwd = path.join(shadowRoot, 'workspace-cwd');
    fs.mkdirSync(pathBinDir, { recursive: true });
    fs.mkdirSync(untrustedCwd, { recursive: true });

    const markerPath = path.join(shadowRoot, 'which-ran.txt');
    fs.writeFileSync(path.join(pathBinDir, 'shadowprobe.cmd'), `@echo off\r\necho FROM_PATH> "${markerPath}"\r\n`, 'utf8');
    fs.writeFileSync(path.join(untrustedCwd, 'shadowprobe.cmd'), `@echo off\r\necho FROM_CWD> "${markerPath}"\r\n`, 'utf8');

    try {
      const r = await accounts.openConsole(
        'Shadow Probe Test',
        'shadowprobe',
        [],
        { PATH: `${pathBinDir}${path.delimiter}${process.env.PATH || ''}` },
        untrustedCwd,
        { minimized: true, closeOnExit: true }
      );
      assert.strictEqual(r.ok, true);

      let winner = '';
      for (let i = 0; i < 20; i++) {
        if (fs.existsSync(markerPath)) {
          winner = fs.readFileSync(markerPath, 'utf8').trim();
          if (winner) break;
        }
        await new Promise((res) => setTimeout(res, 100));
      }
      assert.strictEqual(winner, 'FROM_PATH', 'openConsole must invoke the resolved absolute PATH binary, never cwd shadow file');
    } finally {
      try {
        fs.rmSync(shadowRoot, { recursive: true, force: true, maxRetries: 12, retryDelay: 120 });
      } catch {
        // Windows cmd.exe handle release can linger briefly
      }
    }

    // 2) IDE-only machine: openAgentApp throws, while opening default Antigravity nick falls back cleanly to IDE (.cmd shim)
    const ideOnlyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ide-only-'));
    const ideBinDir = path.join(ideOnlyRoot, 'Programs', 'Antigravity IDE', 'bin');
    fs.mkdirSync(ideBinDir, { recursive: true });
    const ideShimMarker = path.join(ideOnlyRoot, 'ide-shim-ran.txt');
    const ideShimCmd = path.join(ideBinDir, 'antigravity.cmd');
    fs.writeFileSync(ideShimCmd, `@echo off\r\necho IDE_SHIM_OK> "${ideShimMarker}"\r\n`, 'utf8');

    const savedEnv = {
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      ProgramFiles: process.env.ProgramFiles,
      ProgramFilesX86: process.env['ProgramFiles(x86)'],
    };
    process.env.LOCALAPPDATA = ideOnlyRoot;
    process.env.ProgramFiles = path.join(ideOnlyRoot, 'EmptyPF');
    process.env['ProgramFiles(x86)'] = path.join(ideOnlyRoot, 'EmptyPF86');

    try {
      assert.throws(() => accounts.openAgentApp(), /Không tìm thấy AG Agent gốc/);

      const openNickRes = await accounts.openNickWindow({
        id: 'ag-default',
        label: 'Antigravity #1',
        provider: 'antigravity',
        authMode: 'ag-default',
        isCurrent: true,
      });
      assert.strictEqual(openNickRes.ok, true);
      assert.strictEqual(openNickRes.mode, 'ag-default');
      assert.strictEqual(openNickRes.surface, 'ide');
      assert.strictEqual(openNickRes.exe, ideShimCmd);

      let shimOut = '';
      for (let i = 0; i < 20; i++) {
        if (fs.existsSync(ideShimMarker)) {
          shimOut = fs.readFileSync(ideShimMarker, 'utf8').trim();
          if (shimOut) break;
        }
        await new Promise((res) => setTimeout(res, 100));
      }
      assert.strictEqual(shimOut, 'IDE_SHIM_OK');
    } finally {
      if (savedEnv.LOCALAPPDATA === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = savedEnv.LOCALAPPDATA;
      if (savedEnv.ProgramFiles === undefined) delete process.env.ProgramFiles;
      else process.env.ProgramFiles = savedEnv.ProgramFiles;
      if (savedEnv.ProgramFilesX86 === undefined) delete process.env['ProgramFiles(x86)'];
      else process.env['ProgramFiles(x86)'] = savedEnv.ProgramFilesX86;
      try {
        fs.rmSync(ideOnlyRoot, { recursive: true, force: true, maxRetries: 12, retryDelay: 120 });
      } catch {
        // Windows cmd.exe handle release can linger briefly
      }
    }
  }
});

test('cleanDesktopLaunchEnv strips Electron, VSCode, Antigravity internal vars and legacy BYOM proxy vars', () => {
  const dirtyBase = {
    PATH: 'C:\\Windows\\System32',
    SystemRoot: 'C:\\Windows',
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_NO_ATTACH_CONSOLE: '1',
    NODE_OPTIONS: '--inspect=9229',
    CHROME_CRASHPAD_PIPE_NAME: '\\\\.\\pipe\\crashpad_1234',
    VSCODE_IPC_HOOK: '\\\\.\\pipe\\vscode-ipc-main',
    VSCODE_IPC_HOOK_CLI: '\\\\.\\pipe\\vscode-ipc-cli',
    VSCODE_NLS_CONFIG: '{"locale":"vi"}',
    VSCODE_PID: '9999',
    VSCODE_CWD: 'C:\\Temp',
    ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:51234',
    ANTIGRAVITY_CSRF_TOKEN: 'internal-csrf',
    ANTIGRAVITY_CONVERSATION_ID: 'conv-12345678',
    ANTIGRAVITY_PROJECT_ID: 'proj-internal',
    CLOUD_CODE_URL: 'http://127.0.0.1:24180',
    GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:24180/v1',
    AICODE_ENDPOINT_URL: 'http://127.0.0.1:24180',
    GEMINI_API_KEY: 'agy-byom-local',
  };

  const cleaned = accounts.cleanDesktopLaunchEnv({ CODEX_HOME: 'D:\\Profiles\\Codex2' }, dirtyBase);
  assert.strictEqual(cleaned.PATH, 'C:\\Windows\\System32');
  assert.strictEqual(cleaned.SystemRoot, 'C:\\Windows');
  assert.strictEqual(cleaned.CODEX_HOME, 'D:\\Profiles\\Codex2');

  for (const forbidden of [
    'ELECTRON_RUN_AS_NODE',
    'ELECTRON_NO_ATTACH_CONSOLE',
    'NODE_OPTIONS',
    'CHROME_CRASHPAD_PIPE_NAME',
    'VSCODE_IPC_HOOK',
    'VSCODE_IPC_HOOK_CLI',
    'VSCODE_NLS_CONFIG',
    'VSCODE_PID',
    'VSCODE_CWD',
    'ANTIGRAVITY_LS_ADDRESS',
    'ANTIGRAVITY_CSRF_TOKEN',
    'ANTIGRAVITY_CONVERSATION_ID',
    'ANTIGRAVITY_PROJECT_ID',
    'CLOUD_CODE_URL',
    'GOOGLE_GEMINI_BASE_URL',
    'AICODE_ENDPOINT_URL',
    'GEMINI_API_KEY',
  ]) {
    assert.strictEqual(Object.prototype.hasOwnProperty.call(cleaned, forbidden), false, `${forbidden} must be stripped`);
  }
});

test('dispatch two consecutive runs with active ag-ck-* aliasIds, mixed isolated+Codex/ADC, secondary profile validation, verified multi-daemon PID, and relative PATH openConsole', async () => {
  const http = require('node:http');
  const prompt = require('../src/lib/prompt');
  const { dispatchChatCore } = require('../src/main');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-final-v8-'));

  try {
    // 1) Alias resolution & two consecutive dispatches when ag-ck-beta becomes ag-default (with aliasIds: ['ag-ck-beta'])
    const savedTasks = [];
    const mockStore = {
      FILES: store.FILES,
      normalizeTask: store.normalizeTask,
      availableModels: store.availableModels,
      validateTask: store.validateTask,
      loadNicks: () => [],
      loadModels: () => ({ models: [{ id: 'gemini-4-carbon-high', quotaRemaining: 100 }] }),
      upsertTask: (t) => {
        const idx = savedTasks.findIndex((x) => x.id === t.id);
        if (idx >= 0) savedTasks[idx] = t;
        else savedTasks.push(t);
        return t;
      },
    };
    let currentAcct = 'acc-alpha';
    const buildCatalog = () => {
      const models = [{ id: 'gemini-4-carbon-high', displayName: 'Gemini 4 Carbon (High)', provider: 'gemini', quotaRemaining: 90 }];
      if (currentAcct === 'acc-alpha') {
        return [
          {
            id: 'ag-default',
            aliasIds: ['ag-ck-alpha'],
            label: 'Alpha',
            email: 'alpha@example.com',
            provider: 'antigravity',
            authMode: 'ag-default',
            cockpitAccountId: 'acc-alpha',
            isCurrent: true,
            loggedIn: true,
            canPin: true,
            readyState: 'ready',
            models,
            availableModels: models,
          },
          {
            id: 'ag-ck-beta',
            label: 'Beta',
            email: 'beta@example.com',
            provider: 'antigravity',
            authMode: 'ag-profile',
            cockpitAccountId: 'acc-beta',
            isCurrent: false,
            loggedIn: false,
            canPin: false,
            canSwitchAndPin: true,
            readyState: 'ready',
            models,
            availableModels: models,
          },
        ];
      }
      return [
        {
          id: 'ag-default',
          aliasIds: ['ag-ck-beta'],
          label: 'Beta',
          email: 'beta@example.com',
          provider: 'antigravity',
          authMode: 'ag-default',
          cockpitAccountId: 'acc-beta',
          isCurrent: true,
          loggedIn: true,
          canPin: true,
          readyState: 'ready',
          models,
          availableModels: models,
        },
        {
          id: 'ag-ck-alpha',
          label: 'Alpha',
          email: 'alpha@example.com',
          provider: 'antigravity',
          authMode: 'ag-profile',
          cockpitAccountId: 'acc-alpha',
          isCurrent: false,
          loggedIn: false,
          canPin: false,
          canSwitchAndPin: true,
          readyState: 'ready',
          models,
          availableModels: models,
        },
      ];
    };

    const switchedIds = [];
    const dispatchCalls = [];
    const commonDeps = {
      selftest: true,
      gptConnected: false,
      retryDelayMs: 0,
      store: mockStore,
      prompt,
      clipboard: { writeText: () => {} },
      status: { resolveNickCatalog: async () => buildCatalog(), redactSecrets: (s) => s },
      resolveNickCatalog: async () => buildCatalog(),
      loadNicks: () => [],
      refreshModelsLive: async () => {},
      cockpit: {
        switchCockpitAccount: async (id) => {
          switchedIds.push(id);
          currentAcct = id;
          return { ok: true };
        },
      },
      ag: {
        invalidateDaemonCache: () => {},
        dispatchPromptToChat: async (opts) => {
          dispatchCalls.push(opts);
          return { ok: true, mode: 'created', id: 'conv-beta-1234', conversationId: 'conv-beta-1234', daemonPid: 4242 };
        },
      },
      accounts: { bringAgToFront: () => false },
    };

    const betaTask = {
      id: 'task-beta-repeat',
      title: 'Repeat Beta Dispatch',
      project: tmpDir,
      goal: 'Verify alias stability across consecutive dispatches',
      chatMode: 'new',
      agents: [{ name: 'worker-1', nickId: 'ag-ck-beta', model: 'gemini-4-carbon-high', mission: 'Ship backend fix' }],
    };

    const run1 = await dispatchChatCore(betaTask, commonDeps);
    assert.strictEqual(run1.ok, true);
    assert.strictEqual(run1.pushed, true);
    assert.deepStrictEqual(switchedIds, ['acc-beta']);
    assert.strictEqual(run1.task.agents[0].nickId, 'ag-ck-beta');
    assert.strictEqual(dispatchCalls[0].expectedEmail, 'beta@example.com');
    assert.strictEqual(dispatchCalls[0].requireAccountMatch, true);

    // Run 2 while beta is STILL active as ag-default with aliasIds:['ag-ck-beta']: must validate, NOT re-switch, and push!
    const run2 = await dispatchChatCore(run1.task, commonDeps);
    assert.strictEqual(run2.ok, true);
    assert.strictEqual(run2.pushed, true);
    assert.deepStrictEqual(switchedIds, ['acc-beta'], 'should not redundantly switch when beta is already active');
    assert.strictEqual(run2.task.agents[0].nickId, 'ag-ck-beta');
    assert.strictEqual(dispatchCalls[1].expectedEmail, 'beta@example.com');
    assert.strictEqual(dispatchCalls[1].requireAccountMatch, false);

    // 2) Secondary Cockpit AG nick with unlogged isolated profile MUST fail validateTask when paired with primary AG nick
    const twoCockpitCatalog = [
      {
        id: 'ag-default',
        label: 'Primary AG',
        email: 'primary@example.com',
        provider: 'antigravity',
        authMode: 'ag-default',
        cockpitAccountId: 'ck-primary',
        isCurrent: true,
        loggedIn: true,
        canPin: true,
        readyState: 'ready',
        availableModels: [{ id: 'gemini-4-carbon-high' }],
      },
      {
        id: 'ag-ck-second',
        label: 'Secondary AG',
        email: 'secondary@example.com',
        provider: 'antigravity',
        authMode: 'ag-profile',
        cockpitAccountId: 'ck-second',
        isCurrent: false,
        loggedIn: false,
        canPin: false,
        canSwitchAndPin: true,
        readyState: 'ready',
        availableModels: [{ id: 'gemini-4-carbon-high' }],
      },
    ];
    const dualUnlogged = store.validateTask(
      {
        title: 'Dual AG unlogged secondary',
        project: tmpDir,
        agents: [
          { name: 'a1', nickId: 'ag-default', model: 'gemini-4-carbon-high', mission: 'Primary work' },
          { name: 'a2', nickId: 'ag-ck-second', model: 'gemini-4-carbon-high', mission: 'Secondary work' },
        ],
      },
      null,
      twoCockpitCatalog
    );
    assert.strictEqual(dualUnlogged.ok, false);
    assert.ok(dualUnlogged.errors.some((e) => /cửa sổ phụ/.test(e)));

    // 3) Mixed task: unswitchable isolated AG profile + Codex CLI (and + ag-adc) MUST push to primary chat, NOT drop Codex/ADC
    const mixedCatalog = [
      {
        id: 'ag-local-iso',
        label: 'Local Isolated AG',
        email: 'iso@example.com',
        provider: 'antigravity',
        authMode: 'ag-profile',
        profileDir: path.join(tmpDir, 'iso-prof'),
        isCurrent: false,
        loggedIn: true,
        canPin: true,
        canSwitchAndPin: false,
        readyState: 'ready',
        availableModels: [{ id: 'gemini-4-carbon-high' }],
      },
      {
        id: 'codex-default',
        label: 'Codex #1',
        email: 'codex@example.com',
        provider: 'gpt',
        authMode: 'codex-default',
        isCurrent: true,
        loggedIn: true,
        canPin: true,
        readyState: 'ready',
        availableModels: [{ id: 'gpt-5.3-codex' }],
      },
      {
        id: 'ag-adc-1',
        label: 'ADC Profile',
        email: 'adc@example.com',
        provider: 'antigravity',
        authMode: 'ag-adc',
        profileDir: path.join(tmpDir, 'adc-prof'),
        gcpProject: 'demo-gcp-1',
        loggedIn: true,
        canPin: true,
        readyState: 'ready',
        availableModels: [{ id: 'gemini-4-carbon-high' }],
      },
    ];
    for (const [partnerName, partnerNickId, partnerModel] of [
      ['codex-worker', 'codex-default', 'gpt-5.3-codex'],
      ['adc-worker', 'ag-adc-1', 'gemini-4-carbon-high'],
    ]) {
      const mixedDispatches = [];
      const mixedRes = await dispatchChatCore(
        {
          id: `task-mixed-${partnerName}`,
          title: `Mixed ${partnerName}`,
          project: tmpDir,
          goal: 'Preserve all agent groups',
          chatMode: 'new',
          agents: [
            { name: 'iso-ag', nickId: 'ag-local-iso', model: 'gemini-4-carbon-high', mission: 'Isolated AG task' },
            { name: partnerName, nickId: partnerNickId, model: partnerModel, mission: 'Partner CLI task' },
          ],
        },
        {
          ...commonDeps,
          status: { resolveNickCatalog: async () => mixedCatalog, redactSecrets: (s) => s },
          resolveNickCatalog: async () => mixedCatalog,
          ag: {
            invalidateDaemonCache: () => {},
            dispatchPromptToChat: async (opts) => {
              mixedDispatches.push(opts);
              return { ok: true, mode: 'created', id: 'conv-mixed-1111', conversationId: 'conv-mixed-1111', daemonPid: 5555 };
            },
          },
        }
      );
      assert.strictEqual(mixedRes.ok, true);
      assert.strictEqual(mixedRes.pushed, true, `mixed isolated+${partnerName} must push to primary chat`);
      assert.strictEqual(mixedRes.hasSecondaryWindow, true);
      assert.strictEqual(mixedDispatches.length, 1);
      assert.ok(mixedDispatches[0].prompt.includes(partnerName), 'pushed prompt must retain partner agent');
      assert.ok(mixedDispatches[0].prompt.includes('iso-ag'), 'pushed prompt must list isolated AG agent');
    }

    // 4) Multi-daemon account verification + exact winning daemonPid (ignoring stale ANTIGRAVITY_LS_ADDRESS)
    const startMockDaemon = (email, convId) =>
      new Promise((resolve) => {
        const srv = http.createServer((req, res) => {
          let body = '';
          req.on('data', (c) => (body += c));
          req.on('end', () => {
            res.setHeader('Content-Type', 'application/json');
            if (req.url.endsWith('/GetUserStatus')) {
              res.end(JSON.stringify({ userStatus: { email } }));
            } else if (req.url.endsWith('/CreateConversation')) {
              res.end(JSON.stringify({ conversation: { id: convId } }));
            } else {
              res.statusCode = 404;
              res.end('{}');
            }
          });
        });
        srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
      });

    const dOld = await startMockDaemon('alpha@example.com', 'conv-alpha-1111');
    const dTarget = await startMockDaemon('beta@example.com', 'conv-beta-2222');
    const daemonDir = path.join(tmpDir, 'daemons');
    fs.mkdirSync(daemonDir, { recursive: true });
    // Both daemons use process.pid so isProcessAlive passes; give target file distinct port
    fs.writeFileSync(
      path.join(daemonDir, 'hub_1001.json'),
      JSON.stringify({ pid: process.pid, httpPort: dOld.port, csrfToken: 'tok-old' }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(daemonDir, 'hub_1002.json'),
      JSON.stringify({ pid: process.pid, httpPort: dTarget.port, csrfToken: 'tok-beta' }),
      'utf8'
    );
    try {
      const staleEnv = {
        ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${dOld.port}`,
        ANTIGRAVITY_CSRF_TOKEN: 'tok-old',
        ANTIGRAVITY_DAEMON_PID: '999991',
      };
      const verifiedRes = await ag.dispatchPromptToChat(
        {
          title: 'Verified target',
          model: 'gemini-4-carbon-high',
          prompt: 'hello beta',
          chatMode: 'new',
          expectedEmail: 'beta@example.com',
          requireAccountMatch: true,
          daemonDir,
        },
        staleEnv
      );
      assert.strictEqual(verifiedRes.ok, true);
      assert.strictEqual(verifiedRes.conversationId, 'conv-beta-2222');
      assert.strictEqual(verifiedRes.daemonPid, process.pid, 'must return PID of the verified daemon, not stale env PID');

      await assert.rejects(
        () =>
          ag.dispatchPromptToChat(
            {
              title: 'Wrong target',
              model: 'gemini-4-carbon-high',
              prompt: 'hello gamma',
              chatMode: 'new',
              expectedEmail: 'gamma@example.com',
              requireAccountMatch: true,
              daemonDir,
            },
            staleEnv
          ),
        (err) => err && err.code === 'AG_ACCOUNT_MISMATCH'
      );
    } finally {
      dOld.srv.close();
      dTarget.srv.close();
    }

    // 5) Relative PATH entry in openConsole resolves to absolute path BEFORE cwd switches
    if (process.platform === 'win32') {
      const relRoot = path.join(tmpDir, 'rel-path-test');
      const relBin = path.join(relRoot, 'relbin');
      const otherCwd = path.join(relRoot, 'othercwd');
      fs.mkdirSync(relBin, { recursive: true });
      fs.mkdirSync(otherCwd, { recursive: true });
      const marker = path.join(relRoot, 'rel-marker.txt');
      fs.writeFileSync(path.join(relBin, 'relprobe.cmd'), `@echo off\r\necho FROM_REL_PATH> "${marker}"\r\n`, 'utf8');
      fs.writeFileSync(path.join(otherCwd, 'relprobe.cmd'), `@echo off\r\necho FROM_OTHER_CWD> "${marker}"\r\n`, 'utf8');

      const prevCwd = process.cwd();
      try {
        process.chdir(relRoot);
        await accounts.openConsole(
          'Relative Path Test',
          'relprobe',
          [],
          { PATH: `.\\relbin;${process.env.PATH || ''}` },
          otherCwd,
          { minimized: true, closeOnExit: true }
        );
        let relOut = '';
        for (let i = 0; i < 20; i++) {
          if (fs.existsSync(marker)) {
            relOut = fs.readFileSync(marker, 'utf8').trim();
            if (relOut) break;
          }
          await new Promise((r) => setTimeout(r, 100));
        }
        assert.strictEqual(relOut, 'FROM_REL_PATH');
      } finally {
        process.chdir(prevCwd);
      }
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 80 });
    } catch {
      // Ignore transient Windows EPERM if detached cmd.exe from openConsole is still exiting
    }
  }
});

test('v1.0.0 Round 2 hardening (#7, #8, #10, #11, #13): mutex errors, deep event redaction, WS connect guard, IPC DTO sanitize, Codex asset sync', async () => {
  const atomicStore = require('../src/core/atomic-store');
  const eventBus = require('../src/core/event-bus');
  const schema = require('../src/core/schema');
  const registerIpcMod = require('../src/ipc/register-ipc');
  const cockpitWsClient = require('../src/providers/cockpit-ws-client');
  const codexManager = require('../src/providers/codex-manager');
  const status = require('../src/lib/status');

  // #7: withFileLock must never trigger unhandledRejection when operation throws, and subsequent lock calls must succeed
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v100-hardening-'));
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const lockTarget = path.join(tmpRoot, 'lock-target.json');
    await assert.rejects(
      () =>
        atomicStore.withFileLock(lockTarget, async () => {
          throw new Error('simulated lock operation failure');
        }),
      /simulated lock operation failure/
    );
    await new Promise((r) => setImmediate(r));
    const afterErr = await atomicStore.withFileLock(lockTarget, async () => 'recovered-ok');
    assert.strictEqual(afterErr, 'recovered-ok');
    assert.strictEqual(unhandled.length, 0, 'withFileLock must not emit unhandledRejection');

    // #8: event-bus deep recursive secret redaction + allowlist stripping on cockpit events
    const capturedEvents = [];
    const offBus = eventBus.onStateEvent((ev) => capturedEvents.push(ev));
    try {
      const secretBearer = 'Bearer ' + 'jwt_secret_' + 'X'.repeat(20);
      const secretGhp = 'gh' + 'p_' + 'Z'.repeat(28);
      eventBus.emitStateEvent('cockpit:changed', {
        source: 'ws',
        event: 'data_changed',
        meta: { message: `leak ${secretBearer}` },
        unexpectedExtra: 'must-be-dropped',
      });
      eventBus.emitStateEvent('task:progress', {
        taskId: 't-bus-1',
        nested: {
          items: [secretGhp, { note: `Authorization: ${secretBearer}` }],
        },
      });
      const ckEvt = capturedEvents.find((e) => e.type === 'cockpit:changed');
      assert.ok(ckEvt);
      assert.strictEqual(ckEvt.payload.meta, undefined);
      assert.strictEqual(ckEvt.payload.unexpectedExtra, undefined);
      assert.strictEqual(ckEvt.payload.event, 'data_changed');

      const progEvt = capturedEvents.find((e) => e.type === 'task:progress');
      assert.ok(progEvt);
      const serialized = JSON.stringify(progEvt);
      assert.ok(!serialized.includes(secretGhp));
      assert.ok(!serialized.includes('jwt_secret_'));
    } finally {
      offBus();
    }

    // #10: PersistentCockpitWsClient startup connect() failure with valid server.json on closed port must reject cleanly without unhandledRejection
    const http = require('node:http');
    const closedProbe = http.createServer();
    const closedPort = await new Promise((r) => closedProbe.listen(0, '127.0.0.1', () => r(closedProbe.address().port)));
    await new Promise((r) => closedProbe.close(r));

    const ckDir = path.join(tmpRoot, 'ck-closed');
    fs.mkdirSync(ckDir, { recursive: true });
    fs.writeFileSync(
      path.join(ckDir, 'server.json'),
      JSON.stringify({ ws_port: closedPort, pid: process.pid, auth_token: 'tok-closed' }),
      'utf8'
    );
    const client = new cockpitWsClient.PersistentCockpitWsClient({
      cockpitDir: ckDir,
      requestTimeoutMs: 500,
      reconnect: false,
    });
    client.on('error', () => {});
    await Promise.resolve(client.connect()).catch(() => {});
    await new Promise((r) => setTimeout(r, 30));
    client.close();
    assert.strictEqual(unhandled.length, 0);

    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
    assert.match(mainSrc, /cockpitWsClient\.connect\(\)\)\.catch\(/);

    // #11: schema.sanitizeTaskFromRenderer + registerIpc tasks:save strip spoofed runtime fields & enforce limits
    const cleanDto = schema.sanitizeTaskFromRenderer({
      id: 't-spoof',
      title: 'Valid Task',
      secondarySessions: [{ nickId: 'spoofed', pushed: true }],
      primarySession: { pushed: true, daemonPid: 9999 },
      runVersion: 99,
      runStartedAt: '2099-01-01T00:00:00Z',
      agents: Array.from({ length: 20 }, (_, i) => ({ name: `a-${i}`, model: 'm', mission: 'do' })),
    });
    assert.strictEqual(cleanDto.secondarySessions, undefined);
    assert.strictEqual(cleanDto.primarySession, undefined);
    assert.strictEqual(cleanDto.runVersion, undefined);
    assert.strictEqual(cleanDto.runStartedAt, undefined);
    assert.strictEqual(cleanDto.agents.length, schema.MAX_AGENTS);

    const handlers = new Map();
    const mainHtml = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
    const fakeUrl = require('node:url').pathToFileURL(mainHtml).href;
    const fakeWin = {
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, mainFrame: { url: fakeUrl }, send: () => {} },
    };
    const dispose = registerIpcMod.registerIpc({
      electron: {
        ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch) },
        dialog: {},
        clipboard: { writeText: () => {} },
        shell: {},
      },
      getMainWin: () => fakeWin,
      eventBus: { onStateEvent: () => () => {}, emitStateEvent: () => {} },
    });
    try {
      const fakeEvent = { sender: fakeWin.webContents, senderFrame: fakeWin.webContents.mainFrame };
      const saveFn = handlers.get('tasks:save');
      const saved = await saveFn(fakeEvent, {
        id: 't-ipc-clean',
        title: 'IPC Clean Task',
        project: tmpRoot,
        secondarySessions: [{ nickId: 'spoofed', pushed: true }],
        primarySession: { pushed: true },
        runVersion: 42,
        agents: [{ name: 'a1', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'work' }],
      });
      assert.strictEqual(saved.secondarySessions, undefined);
      assert.strictEqual(saved.primarySession, undefined);
      assert.strictEqual(saved.runVersion, undefined);

      const savedOverLimit = await saveFn(fakeEvent, {
        title: 'A'.repeat(250),
        agents: Array.from({ length: 17 }, (_, i) => ({ name: `a-${i}`, model: 'm', mission: 'x' })),
      });
      assert.strictEqual(savedOverLimit.agents.length, schema.MAX_AGENTS);
      assert.strictEqual(savedOverLimit.title.length, schema.MAX_TASK_TITLE_LEN);
      await assert.rejects(() => saveFn(fakeEvent, ['not-an-object']), /không hợp lệ/);
    } finally {
      dispose();
    }

    // #13: openIsolatedCodex & loginNick(codex-home) call codexManager.ensureSharedCodexAssets(profileDir)
    const origEnsure = codexManager.ensureSharedCodexAssets;
    const origResolveCodex = status.resolveCodexBin;
    const syncedDirs = [];
    const fakeCodexBin = process.platform === 'win32'
      ? path.join(tmpRoot, 'codex-noop.cmd')
      : path.join(tmpRoot, 'codex-noop.sh');
    fs.writeFileSync(fakeCodexBin, process.platform === 'win32' ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n', 'utf8');
    try {
      codexManager.ensureSharedCodexAssets = (dir) => {
        syncedDirs.push(dir);
        return { ok: true, copied: [], skipped: [] };
      };
      status.resolveCodexBin = () => fakeCodexBin;

      const codexNick = { id: 'codex-iso-r2', provider: 'gpt', authMode: 'codex-home', label: 'Codex Iso R2' };
      const resOpen = await accounts.openNickWindow(codexNick);
      assert.strictEqual(resOpen.mode, 'codex-isolated');
      assert.strictEqual(syncedDirs.length, 1);
      assert.ok(syncedDirs[0].includes('codex-iso-r2'));
    } finally {
      codexManager.ensureSharedCodexAssets = origEnsure;
      status.resolveCodexBin = origResolveCodex;
    }
  } finally {
    process.off('unhandledRejection', onUnhandled);
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 15, retryDelay: 80 });
    } catch {
      // Ignore transient Windows EPERM on detached child cleanup
    }
  }
});
