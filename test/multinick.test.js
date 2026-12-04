'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.env.AGY_TEAM_DATA) {
  process.env.AGY_TEAM_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-team-multinick-'));
}

const store = require('../src/lib/store');
const status = require('../src/lib/status');
const prompt = require('../src/lib/prompt');
const ag = require('../src/lib/antigravity');
const accounts = require('../src/lib/accounts');
const office = require('../src/lib/office');
const swarm = require('../src/lib/swarm');

const PROJ_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-proj-mn-'));

test('multi-nick CRUD strips secrets, normalizes codex->gpt, rejects legacy BYOM, and protects ag-default', () => {
  const saved = store.upsertNick({
    id: 'nick-b-codex',
    label: 'Nick B GPT Codex',
    provider: 'codex',
    authMode: 'codex-home',
    email: 'worker.b@example.com',
    apiKey: 'secret-should-never-persist',
    token: 'tok-should-never-persist',
    password: 'pw-should-never-persist',
  });
  assert.strictEqual(saved.id, 'nick-b-codex');
  assert.strictEqual(saved.provider, 'gpt');
  assert.strictEqual(saved.apiKey, undefined);
  assert.strictEqual(saved.token, undefined);
  assert.strictEqual(saved.password, undefined);

  const rawOnDisk = fs.readFileSync(store.FILES.nicks, 'utf8');
  assert.doesNotMatch(rawOnDisk, /secret-should-never-persist|tok-should-never-persist|pw-should-never-persist/);

  assert.throws(() => store.upsertNick({ id: 'legacy-byom', authMode: 'byom-api' }), /không hợp lệ|ngừng hỗ trợ/i);
  assert.throws(() => store.deleteNick('ag-default'), /ag-default|mặc định/i);
  store.deleteNick('nick-b-codex');
  assert.ok(!store.loadNicks().some((n) => n.id === 'nick-b-codex'));
});

test('uniqueAgentNames preserves -2 suffix even on 24-character agent names', () => {
  const longName = 'abcdefghijklmnopqrstuvwx'; // 24 chars
  const t = store.normalizeTask({
    title: 'Long names',
    project: PROJ_DIR,
    agents: [
      { name: longName, model: 'gemini-4-carbon-high', mission: 'one' },
      { name: longName, model: 'gemini-4-neon-high', mission: 'two' },
    ],
  });
  assert.strictEqual(t.agents[0].name, longName);
  assert.strictEqual(t.agents[1].name, `${longName.slice(0, 22)}-2`);
  assert.strictEqual(t.agents[1].name.length, 24);
  assert.notStrictEqual(t.agents[0].name, t.agents[1].name);
});

test('validateTask enforces per-nick pinning, model quota, exhausted state, and directory check', () => {
  const catalog = [
    {
      id: 'nick-a',
      label: 'Nick A',
      provider: 'antigravity',
      authMode: 'ag-default',
      loggedIn: true,
      canPin: true,
      readyState: 'ready',
      availableModels: [{ id: 'gemini-4-carbon-high', displayName: 'Gemini 4 Carbon (High)' }],
    },
    {
      id: 'nick-b',
      label: 'Nick B',
      provider: 'antigravity',
      authMode: 'ag-adc',
      profileDir: path.join(os.tmpdir(), 'adc-b'),
      gcpProject: 'demo-gcp',
      loggedIn: true,
      canPin: true,
      readyState: 'ready',
      availableModels: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)' }],
    },
    {
      id: 'nick-unpinned',
      label: 'Nick Unpinned',
      provider: 'antigravity',
      authMode: 'ag-windows-user',
      loggedIn: true,
      canPin: false,
      pinReason: 'Dùng chung keyring OS',
      availableModels: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)' }],
    },
    {
      id: 'cx-exhausted',
      label: 'GPT Codex Exhausted',
      provider: 'gpt',
      authMode: 'codex-default',
      loggedIn: true,
      canPin: false,
      readyState: 'exhausted',
      availableModels: [],
    },
  ];

  // Valid: Nick A -> Gemini Carbon, Nick B -> Gemini Neon
  const validTask = store.normalizeTask({
    title: 'Dual Gemini Nicks',
    project: PROJ_DIR,
    agents: [
      { name: 'carbon-worker', nickId: 'nick-a', model: 'gemini-4-carbon-high', mission: 'Build module A' },
      { name: 'neon-worker', nickId: 'nick-b', model: 'gemini-4-neon-high', mission: 'Build module B' },
    ],
  });
  const okRes = store.validateTask(validTask, null, catalog);
  assert.strictEqual(okRes.ok, true, okRes.errors.join('; '));

  // Prompt carries both nicks and ADC isolation instructions with zero BYOM references
  const promptText = prompt.buildTaskPrompt(validTask, 'models.json', catalog);
  assert.match(promptText, /Nick A/);
  assert.match(promptText, /Nick B/);
  assert.match(promptText, /gemini-4-carbon-high/);
  assert.match(promptText, /gemini-4-neon-high/);
  assert.match(promptText, /CLOUDSDK_CONFIG/);
  assert.doesNotMatch(promptText, /byom/i);

  // Reject unpinnable nick
  const badPin = store.normalizeTask({
    title: 'Unpinned',
    project: PROJ_DIR,
    agents: [{ nickId: 'nick-unpinned', model: 'gemini-4-neon-high', mission: 'Do X' }],
  });
  const badPinRes = store.validateTask(badPin, null, catalog);
  assert.strictEqual(badPinRes.ok, false);
  assert.match(badPinRes.errors.join('\n'), /ghim|Dùng chung keyring/i);

  // Reject exhausted GPT · Codex nick
  const exhaustedTask = store.normalizeTask({
    title: 'Exhausted GPT Codex',
    project: PROJ_DIR,
    agents: [{ nickId: 'cx-exhausted', model: 'gpt-5.3-codex', mission: 'Task 1' }],
  });
  const exhaustedRes = store.validateTask(exhaustedTask, null, catalog);
  assert.strictEqual(exhaustedRes.ok, false);
  assert.match(exhaustedRes.errors.join('\n'), /hết lượt/i);

  // Reject file path passed instead of directory for project
  const filePath = path.join(PROJ_DIR, 'not-a-dir.txt');
  fs.writeFileSync(filePath, 'hi', 'utf8');
  const fileProjTask = store.normalizeTask({
    title: 'File project',
    project: filePath,
    agents: [{ nickId: 'nick-a', model: 'gemini-4-carbon-high', mission: 'Task 1' }],
  });
  const fileProjRes = store.validateTask(fileProjTask, null, catalog);
  assert.strictEqual(fileProjRes.ok, false);
  assert.match(fileProjRes.errors.join('\n'), /thư mục/i);
});

test('security guards: loopback LS, openConsole metachars, chatgptAction id, convId traversal, secret redaction', async () => {
  assert.strictEqual(ag.isLoopbackLsAddress('127.0.0.1:41234'), true);
  assert.strictEqual(ag.isLoopbackLsAddress('localhost:8080'), true);
  assert.strictEqual(ag.isLoopbackLsAddress('[::1]:9000'), true);
  assert.strictEqual(ag.isLoopbackLsAddress('evil.example.com:8080'), false);
  assert.strictEqual(ag.isLoopbackLsAddress('127.0.0.1:8080/ hijack'), false);
  assert.strictEqual(ag.isLoopbackLsAddress('user@127.0.0.1:8080'), false);
  assert.strictEqual(ag.getLsInfo({ ANTIGRAVITY_LS_ADDRESS: 'evil.example.com:80', ANTIGRAVITY_CSRF_TOKEN: 'x' }).available, false);

  assert.throws(() => accounts.openConsole('Bad"Title&calc', 'cmd.exe', []), /Tiêu đề/i);
  assert.throws(() => accounts.openConsole('Safe Title', 'cmd.exe', ['--ok', 'bad&whoami']), /Tham số không hợp lệ/i);
  await assert.rejects(() => accounts.chatgptAction('use', '../bad id!'), /Account ID không hợp lệ/);

  assert.strictEqual(swarm.isValidConvId('4129bb7f-valid_id'), true);
  assert.strictEqual(swarm.isValidConvId('../etc/passwd'), false);
  assert.deepStrictEqual(swarm.readBoard(os.tmpdir(), '../../outside'), []);

  // Construct fake tokens dynamically so static privacy scanner stays clean
  const fakeGh = 'gh' + 'o_' + 'A'.repeat(28);
  const fakeSk = 's' + 'k-proj-' + 'B'.repeat(28);
  const sample = `token=${fakeGh} key=${fakeSk} Authorization: Bearer my.jwt.tok password: supersecret`;
  for (const fn of [office.redactSecrets, status.redactSecrets]) {
    const out = fn(sample);
    assert.ok(!out.includes(fakeGh));
    assert.ok(!out.includes(fakeSk));
    assert.ok(!out.includes('my.jwt.tok'));
    assert.ok(!out.includes('supersecret'));
  }
});

test('writeJsonAsync serializes concurrent writes to the same file cleanly', async () => {
  const target = path.join(os.tmpdir(), `agy-mutex-${Date.now()}.json`);
  await Promise.all(Array.from({ length: 12 }, (_, idx) => store.writeJsonAsync(target, { seq: idx })));
  const finalObj = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.strictEqual(finalObj.seq, 11);
  fs.unlinkSync(target);
});

test('antigravity.callLs blocks HTTP redirects so CSRF token never leaves loopback', async () => {
  const http = require('node:http');
  const srv = http.createServer((_req, res) => {
    res.writeHead(302, { Location: 'http://example.com/collect' });
    res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    await assert.rejects(
      () =>
        ag.callLs(
          'ListConversations',
          { pageSize: 1 },
          { ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${port}`, ANTIGRAVITY_CSRF_TOKEN: 'csrf-tok' }
        ),
      /redirect|fetch/i
    );
  } finally {
    srv.close();
  }
});

test('resolveNickCatalog marks duplicate profileDirs unpinnable, strips legacy byom, and prompt emits AGY_EXECUTION_MANIFEST', async () => {
  const sharedDir = store.nickProfileDir('shared-cx-dir');
  fs.mkdirSync(sharedDir, { recursive: true });
  fs.writeFileSync(path.join(sharedDir, 'auth.json'), JSON.stringify({ email: 'dup@example.com' }), 'utf8');

  const uniqueDir = store.nickProfileDir('unique-cx-dir');
  fs.mkdirSync(uniqueDir, { recursive: true });
  fs.writeFileSync(path.join(uniqueDir, 'auth.json'), JSON.stringify({ email: 'unique@example.com', plan_type: 'pro' }), 'utf8');

  const saved = [
    { id: 'cx-one', label: 'CX One', provider: 'codex', authMode: 'codex-home', profileDir: sharedDir },
    { id: 'cx-two', label: 'CX Two', provider: 'codex', authMode: 'codex-home', profileDir: sharedDir },
    { id: 'cx-three', label: 'CX Three', provider: 'codex', authMode: 'codex-home', profileDir: uniqueDir },
    { id: 'legacy-byom', label: 'BDDevLab (BYOM)', provider: 'chatgpt', authMode: 'byom-api', modelIds: ['byom/shared-route'] },
  ];
  const cat = await status.resolveNickCatalog(saved, { capturedAt: new Date().toISOString(), models: [] }, {
    codexExe: null,
  });
  assert.ok(!cat.some((n) => n.id === 'legacy-byom' || /bddevlab/i.test(n.label)));

  const n1 = cat.find((n) => n.id === 'cx-one');
  const n2 = cat.find((n) => n.id === 'cx-two');
  const n3 = cat.find((n) => n.id === 'cx-three');
  assert.strictEqual(n1.canPin, false);
  assert.strictEqual(n2.canPin, false);
  assert.strictEqual(n3.canPin, true);
  assert.strictEqual(n3.provider, 'gpt');
  assert.strictEqual(n3.planTier, 'PRO');

  const t = store.normalizeTask({
    title: 'Manifest check',
    project: PROJ_DIR,
    agents: [{ name: 'w1', nickId: 'cx-three', model: 'gpt-5.4', mission: 'Test manifest' }],
  });
  const text = prompt.buildTaskPrompt(t, 'models.json', cat);
  assert.match(text, /AGY_EXECUTION_MANIFEST/);
  assert.match(text, /"nickId":\s*"cx-three"/);
  assert.doesNotMatch(text, /byom/i);

  const sanitized = status.parseByomAccounts({
    accounts: [],
    pool: { strategy: 'fill-first', stickyLimit: 2, leakedSecret: 'should-be-dropped' },
  });
  assert.strictEqual(sanitized.pool.leakedSecret, undefined);
});

test('mixed execution mechanisms in prompt manifest (4 clean mechanisms), office floor guard, and safe nick path guard', async () => {
  const mixedCatalog = [
    { id: 'ag-default', label: 'AG Main', provider: 'antigravity', authMode: 'ag-default', loggedIn: true, canPin: true, availableModels: [{ id: 'gemini-4-carbon-high' }] },
    { id: 'ag-win2', label: 'AG Win 2', provider: 'antigravity', authMode: 'ag-profile', profileDir: path.join(os.tmpdir(), 'ag-w2'), loggedIn: true, canPin: true, availableModels: [{ id: 'claude-sonnet-5-5-high' }] },
    { id: 'cx-main', label: 'Codex Main', provider: 'gpt', authMode: 'codex-default', loggedIn: true, canPin: true, availableModels: [{ id: 'gpt-5.3-codex' }] },
    { id: 'cx-b', label: 'Codex B', provider: 'gpt', authMode: 'codex-home', profileDir: path.join(os.tmpdir(), 'cx-b'), loggedIn: true, canPin: true, availableModels: [{ id: 'gpt-5.4' }] },
    { id: 'adc-c', label: 'ADC C', provider: 'antigravity', authMode: 'ag-adc', profileDir: path.join(os.tmpdir(), 'adc-c'), gcpProject: 'proj-c', loggedIn: true, canPin: true, availableModels: [{ id: 'gemini-4-neon-high' }] },
  ];
  const mixedTask = store.normalizeTask({
    title: 'Mixed runtimes',
    project: PROJ_DIR,
    agents: [
      { name: 'a1', nickId: 'ag-default', model: 'gemini-4-carbon-high', mission: 'm1' },
      { name: 'a2', nickId: 'ag-win2', model: 'claude-sonnet-5-5-high', mission: 'm2' },
      { name: 'a3', nickId: 'cx-main', model: 'gpt-5.3-codex', mission: 'm3' },
      { name: 'a4', nickId: 'cx-b', model: 'gpt-5.4', mission: 'm4' },
      { name: 'a5', nickId: 'adc-c', model: 'gemini-4-neon-high', mission: 'm5' },
    ],
  });
  const pText = prompt.buildTaskPrompt(mixedTask, 'models.json', mixedCatalog);
  assert.match(pText, /"launchMechanism":\s*"swarm_worker"/);
  assert.match(pText, /"launchMechanism":\s*"ag_isolated_instance"/);
  assert.match(pText, /"launchMechanism":\s*"codex_cli_default"/);
  assert.match(pText, /"launchMechanism":\s*"codex_cli_isolated"/);
  assert.match(pText, /"launchMechanism":\s*"agy_adc_isolated"/);
  assert.doesNotMatch(pText, /byom/i);

  assert.strictEqual(office.canAutoLoginFloor(PROJ_DIR), false);

  const nicksRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nicks-root-'));
  assert.throws(() => store.verifySafeNickPath(nicksRoot, path.join(nicksRoot, '..', 'outside-dir')));
});
