'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AGY_TEAM_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-team-data-'));

const store = require('../src/lib/store');
const prompt = require('../src/lib/prompt');
const swarm = require('../src/lib/swarm');
const status = require('../src/lib/status');

const PROJECT = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-proj-'));

function writeModels(models) {
  store.writeJson(store.FILES.models, { capturedAt: '2026-12-04T16:36:28Z', models });
}

test('providerOf + parsePercent + sanitizeModelsList strips legacy byom/bddevlab', () => {
  assert.strictEqual(store.providerOf('gpt-5.3-codex'), 'gpt');
  assert.strictEqual(store.providerOf('codex-mini-latest'), 'gpt');
  assert.strictEqual(store.providerOf('o3-pro'), 'gpt');
  assert.strictEqual(store.providerOf('o1-mini'), 'gpt');
  assert.strictEqual(store.providerOf('o4-mini'), 'gpt');
  assert.strictEqual(store.providerOf('gemini-4-neon-low'), 'gemini');
  assert.strictEqual(store.providerOf('claude-opus-5-5-high'), 'claude');
  assert.strictEqual(store.parsePercent('87%'), 87);
  assert.strictEqual(store.parsePercent(null), null);
});

test('availableModels hides zero-quota models, strips legacy byom/*, and hides GPT when no account connected', () => {
  writeModels([
    { id: 'gemini-a', displayName: 'Gemini A', quotaRemaining: '87%', quotaResets: '2026-12-04T19:45:09Z' },
    { id: 'gemini-empty', displayName: 'Gemini Empty', quotaRemaining: '0%', quotaResets: '2026-12-04T19:45:09Z' },
    { id: 'gpt-5.3-codex', displayName: 'GPT-5.3 Codex', quotaRemaining: '100%' },
    { id: 'byom/legacy-dropped', displayName: 'Legacy BYOM', quotaRemaining: '100%' },
    { id: 'claude-opus-5-5-low', displayName: 'Claude', quotaRemaining: null },
  ]);
  const m = store.loadModels();
  assert.strictEqual(m.models.length, 4);
  const withGpt = store.availableModels(m.models, { gptConnected: true }).map((x) => x.id);
  assert.deepStrictEqual(withGpt, ['gemini-a', 'gpt-5.3-codex', 'claude-opus-5-5-low']);
  const noGpt = store.availableModels(m.models, { gptConnected: false }).map((x) => x.id);
  assert.deepStrictEqual(noGpt, ['gemini-a', 'claude-opus-5-5-low']);
  assert.strictEqual(m.models[0].quotaResets, '2026-12-04T19:45:09Z');
});

test('availableModels hides models whose weekly bucket is empty', () => {
  writeModels([
    { id: 'claude-x', displayName: 'C', quotaRemaining: '14%', weeklyRemaining: '0%' },
    { id: 'gemini-y', displayName: 'G', quotaRemaining: '83%', weeklyRemaining: '92%' },
  ]);
  const ids = store.availableModels(store.loadModels().models).map((m) => m.id);
  assert.deepStrictEqual(ids, ['gemini-y']);
});

test('normalizeTask auto-names agents and keeps names unique', () => {
  const t = store.normalizeTask({
    title: 'X',
    project: PROJECT,
    agents: [
      { model: 'byom/gpt-x', mission: 'a' },
      { model: 'gemini-a', mission: 'b' },
      { name: 'dup', model: 'gemini-a', mission: 'c' },
      { name: 'dup', model: 'gemini-a', mission: 'd' },
      { name: 'Bad Name!', model: 'claude-opus-5-5-low', mission: 'e' },
    ],
  });
  assert.deepStrictEqual(t.agents.map((a) => a.name), ['gpt-1', 'gemini-2', 'dup', 'dup-2', 'claude-5']);
  t.agents.forEach((a) => assert.match(a.name, store.NAME_RE));
  assert.strictEqual(t.status, 'todo');
});

test('validateTask reports missing fields and unavailable models', () => {
  const empty = store.validateTask(store.normalizeTask({}), new Set());
  assert.ok(!empty.ok);
  assert.ok(empty.errors.some((e) => e.includes('tên')));
  assert.ok(empty.errors.some((e) => e.includes('project')));
  const t = store.normalizeTask({ title: 'X', project: PROJECT, agents: [{ model: 'gemini-empty', mission: 'm' }] });
  const v = store.validateTask(t, new Set(['gemini-a']));
  assert.ok(!v.ok);
  assert.match(v.errors.join(), /hết lượt/);
  const ok = store.validateTask(store.normalizeTask({ title: 'X', project: PROJECT, agents: [{ model: 'gemini-a', mission: 'm' }] }), new Set(['gemini-a']));
  assert.ok(ok.ok, ok.errors.join());
});

test('task CRUD roundtrip', () => {
  const t = store.upsertTask({ title: 'One', project: PROJECT, agents: [{ model: 'gemini-a', mission: 'm' }] });
  assert.ok(t.id);
  assert.strictEqual(store.loadTasks().length, 1);
  store.upsertTask({ ...t, status: 'running' });
  assert.strictEqual(store.loadTasks()[0].status, 'running');
  store.deleteTask(t.id);
  assert.strictEqual(store.loadTasks().length, 0);
});

test('task prompt lists agents with pinned models and codex step', () => {
  const t = store.normalizeTask({ title: 'Fix', project: PROJECT, goal: 'g', agents: [{ model: 'gpt-5.3-codex', mission: 'do a' }, { model: 'gemini-a', mission: 'do b' }] });
  const text = prompt.buildTaskPrompt(t, 'C:\\m.json');
  assert.match(text, /\/swarm/);
  assert.match(text, /@gpt-1 · `gpt-5\.3-codex` — do a/);
  assert.match(text, /@gemini-2 · `gemini-a` — do b/);
  assert.match(text, /codex\.codex_review_diff/);
  const noCodex = prompt.buildTaskPrompt({ ...t, codexReview: false }, 'm');
  assert.doesNotMatch(noCodex, /codex_review_diff/);
});

test('parseBoardText skips malformed lines', () => {
  const text = [JSON.stringify({ seq: 2, agent: 'b', text: 'x' }), '{bad', JSON.stringify({ seq: 1, agent: 'a', text: 'y' })].join('\n');
  assert.deepStrictEqual(swarm.parseBoardText(text).map((m) => m.seq), [1, 2]);
  assert.deepStrictEqual(swarm.parseBoardText(text, 1).map((m) => m.seq), [2]);
});

test('reads swarm board from synthetic brain dir and lists real sessions if present', () => {
  const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-brain-'));
  const swDir = path.join(tmpBrain, 'conv-1', '.system_generated', 'swarm');
  fs.mkdirSync(swDir, { recursive: true });
  fs.writeFileSync(path.join(swDir, 'swarm.json'), JSON.stringify({ version: 1, backend: 'local', swarm_id: 'conv-1' }));
  fs.writeFileSync(path.join(swDir, 'members.json'), JSON.stringify({ title: 'Demo', members: { coordinator: { role: 'coordinator', model: 'gemini-4-hydrogen-high' } } }));
  fs.writeFileSync(path.join(swDir, 'board.jsonl'), JSON.stringify({ seq: 1, agent: 'coordinator', text: 'hello' }) + '\n');
  const sessions = swarm.listSwarmSessions(tmpBrain);
  assert.strictEqual(sessions.length, 1);
  assert.strictEqual(swarm.readBoard(tmpBrain, 'conv-1').length, 1);
  const real = swarm.listSwarmSessions();
  assert.ok(Array.isArray(real));
});

test('buildSurfaces maps IDE / Agent / CLI states', () => {
  const sf = status.buildSurfaces({
    agy: { nick1Logged: true },
    byomAccounts: { ok: true, accounts: [{ status: 'connected' }] },
    byomGateway: { ideInSync: true, agentHook: true, cliInSync: true },
    codex: { loggedIn: true },
    gh: { loggedIn: true, gitCredential: true },
  });
  assert.deepStrictEqual(sf.chatgpt, { ide: true, agent: true, cli: true, connected: true });
  assert.deepStrictEqual(sf.github, { ide: true, agent: true, cli: true });
  assert.strictEqual(sf.antigravity.cli, true);
  assert.strictEqual(typeof sf.antigravity.ideInstalled, 'boolean');
  assert.strictEqual(typeof sf.antigravity.agentInstalled, 'boolean');
  assert.strictEqual(typeof sf.antigravity.cliInstalled, 'boolean');
  assert.strictEqual(sf.antigravity.cliVersion, null);
});

test('resolveAgIdeExe, resolveAgAgentExe, resolveAgCliExe strictly separate IDE vs Agent App vs CLI', () => {
  const ladOnlyAgent = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-lad-agent-'));
  const emptyPf = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-pf-empty-'));
  const agentBin = path.join(ladOnlyAgent, 'Programs', 'antigravity', 'Antigravity.exe');
  fs.mkdirSync(path.dirname(agentBin), { recursive: true });
  fs.writeFileSync(agentBin, 'MZ-agent', 'utf8');

  assert.strictEqual(status.resolveAgAgentExe(ladOnlyAgent, emptyPf), agentBin);
  assert.strictEqual(status.resolveAgIdeExe(ladOnlyAgent, emptyPf), null, 'AG IDE resolver must NEVER match Programs\\antigravity\\Antigravity.exe');
  assert.strictEqual(status.resolveAgCliExe(ladOnlyAgent, ''), null);

  const ladOnlyIde = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-lad-ide-'));
  const ideBin = path.join(ladOnlyIde, 'Programs', 'Antigravity IDE', 'Antigravity IDE.exe');
  fs.mkdirSync(path.dirname(ideBin), { recursive: true });
  fs.writeFileSync(ideBin, 'MZ-ide', 'utf8');

  assert.strictEqual(status.resolveAgIdeExe(ladOnlyIde, emptyPf), ideBin);
  assert.strictEqual(status.resolveAgAgentExe(ladOnlyIde, emptyPf), null, 'AG Agent resolver must NEVER match Antigravity IDE');

  const ladCmdOnly = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-lad-idecmd-'));
  const ideCmd = path.join(ladCmdOnly, 'Programs', 'Antigravity IDE', 'bin', 'antigravity-ide.cmd');
  fs.mkdirSync(path.dirname(ideCmd), { recursive: true });
  fs.writeFileSync(ideCmd, '@echo off', 'utf8');
  assert.strictEqual(status.resolveAgIdeExe(ladCmdOnly, emptyPf), ideCmd);

  const pfBoth = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-pf-both-'));
  const pfIde = path.join(pfBoth, 'Antigravity IDE', 'Antigravity IDE.exe');
  const pfAgent = path.join(pfBoth, 'Antigravity', 'Antigravity.exe');
  fs.mkdirSync(path.dirname(pfIde), { recursive: true });
  fs.mkdirSync(path.dirname(pfAgent), { recursive: true });
  fs.writeFileSync(pfIde, 'MZ-pf-ide', 'utf8');
  fs.writeFileSync(pfAgent, 'MZ-pf-agent', 'utf8');
  const emptyLad = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-lad-empty-'));
  assert.strictEqual(status.resolveAgIdeExe(emptyLad, pfBoth), pfIde);
  assert.strictEqual(status.resolveAgAgentExe(emptyLad, pfBoth), pfAgent);

  // CLI discovery: %LOCALAPPDATA%\agy\bin\agy.exe -> Programs\antigravity\bin\agy.exe -> Programs\Antigravity IDE\bin\agy.exe -> quoted PATH
  const cliDirect = path.join(ladOnlyAgent, 'agy', 'bin', 'agy.exe');
  fs.mkdirSync(path.dirname(cliDirect), { recursive: true });
  fs.writeFileSync(cliDirect, 'MZ-cli', 'utf8');
  assert.strictEqual(status.resolveAgCliExe(ladOnlyAgent, ''), cliDirect);

  const ladIdeCliOnly = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-lad-idecli-'));
  const cliInsideIdeBin = path.join(ladIdeCliOnly, 'Programs', 'Antigravity IDE', 'bin', 'agy.exe');
  fs.mkdirSync(path.dirname(cliInsideIdeBin), { recursive: true });
  fs.writeFileSync(cliInsideIdeBin, 'MZ-ide-cli', 'utf8');
  assert.strictEqual(status.resolveAgCliExe(ladIdeCliOnly, ''), cliInsideIdeBin);

  const pathBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag path cli '));
  const cliInPath = path.join(pathBinDir, 'agy.exe');
  fs.writeFileSync(cliInPath, 'MZ-path-cli', 'utf8');
  const quotedPathEnv = [`"${pathBinDir}"`, '""'].join(path.delimiter);
  assert.strictEqual(status.resolveAgCliExe(emptyLad, quotedPathEnv), cliInPath);

  const sfInstalled = status.buildSurfaces({
    ideSignedIn: true,
    agentSignedIn: false,
    agy: { ok: true, nick1Logged: true, version: 'agy 2.5.0' },
    ideExe: ideBin,
    agentExe: null,
    cliExe: cliDirect,
    codex: { loggedIn: false },
    gh: { loggedIn: false, gitCredential: false },
  });
  assert.deepStrictEqual(sfInstalled.antigravity, {
    ide: true,
    agent: false,
    cli: true,
    ideInstalled: true,
    agentInstalled: false,
    cliInstalled: true,
    cliVersion: 'agy 2.5.0',
  });
});

test('parseByomAccounts maps fields', () => {
  const r = status.parseByomAccounts({ accounts: [{ id: 'x', email: 'a@b.c', planType: 'plus', status: 'connected', active: true, expiresAt: 0 }] });
  assert.ok(r.ok);
  assert.strictEqual(r.accounts[0].expiresAt, new Date(0).toISOString());
});
