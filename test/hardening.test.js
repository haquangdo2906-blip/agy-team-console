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

test('accounts input validation rejects invalid presets, model ids, keys, and actions', async () => {
  await assert.rejects(() => accounts.addApiProvider({ preset: 'bad-preset', model: 'gpt-x', apiKey: '12345678' }), /Preset/);
  await assert.rejects(() => accounts.addApiProvider({ preset: 'openai', model: 'bad model!', apiKey: '12345678' }), /Model ID/);
  await assert.rejects(() => accounts.addApiProvider({ preset: 'openai', model: 'gpt-4.1', apiKey: 'short' }), /API key/);
  await assert.rejects(() => accounts.chatgptAction('rm-rf', 'acc-1'), /Hành động không hợp lệ/);
});
