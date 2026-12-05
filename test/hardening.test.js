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

  // 3) Test CLI resolution order: PATH fallback -> IDE bin -> Agent bin -> %LOCALAPPDATA%\agy\bin\agy.exe
  const pathCliExe = path.join(pathBin, 'agy.exe');
  fs.writeFileSync(pathCliExe, 'MZ-cli-path', 'utf8');
  assert.strictEqual(accounts.resolveAgCliExe({ ...opts, pathEnv: pathBin }), pathCliExe);

  const primaryCliExe = path.join(localAppData, 'agy', 'bin', 'agy.exe');
  fs.mkdirSync(path.dirname(primaryCliExe), { recursive: true });
  fs.writeFileSync(primaryCliExe, 'MZ-cli-primary', 'utf8');
  assert.strictEqual(accounts.resolveAgCliExe({ ...opts, pathEnv: pathBin }), primaryCliExe);

  fs.rmSync(root, { recursive: true, force: true });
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
