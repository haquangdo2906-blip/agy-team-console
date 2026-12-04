'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

if (!process.env.AGY_TEAM_DATA) {
  process.env.AGY_TEAM_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-team-cockpit-test-'));
}

const store = require('../src/lib/store');
const status = require('../src/lib/status');
const prompt = require('../src/lib/prompt');

function createCockpitFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-fixture-'));

  // Plant canary files that MUST NEVER be read or leaked
  fs.writeFileSync(path.join(dir, 'secure-account-storage.key'), 'CANARY_STORAGE_MASTER_SECRET_DO_NOT_READ', 'utf8');
  fs.mkdirSync(path.join(dir, 'accounts'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'accounts', 'acc-alpha-0001.json'),
    JSON.stringify({ refreshToken: 'CANARY_ENCRYPTED_REFRESH_SECRET_DO_NOT_READ' }),
    'utf8'
  );

  // 1. antigravity_accounts.sqlite
  const agDb = new DatabaseSync(path.join(dir, 'antigravity_accounts.sqlite'));
  agDb.exec(`
    CREATE TABLE summaries (
      source INTEGER NOT NULL,
      position INTEGER NOT NULL,
      account_id TEXT NOT NULL,
      email TEXT NOT NULL,
      name TEXT,
      created_at INTEGER NOT NULL,
      last_used INTEGER NOT NULL,
      plan_type TEXT,
      subscription_active_until TEXT,
      PRIMARY KEY(source, position)
    );
    CREATE TABLE account_index_state (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
      state TEXT NOT NULL
    );
  `);
  const insertAgSummary = agDb.prepare(`
    INSERT INTO summaries (source, position, account_id, email, name, created_at, last_used, plan_type, subscription_active_until)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertAgSummary.run(1, 0, 'acc-alpha-0001', 'alpha.ultra@example.com', 'Alpha Lead', 1796330000, 1796334000, null, null);
  insertAgSummary.run(1, 1, 'acc-beta-0002', 'beta.ultra@example.com', 'Beta Runner', 1796320000, 1796325000, 'ultra', null);
  insertAgSummary.run(1, 2, 'acc-free-0003', 'free.verify@example.com', 'Free Unverified', 1796310000, 1796310000, null, null);

  agDb
    .prepare('INSERT INTO account_index_state (singleton, state) VALUES (1, ?)')
    .run(JSON.stringify({ current_id: 'acc-alpha-0001' }));
  agDb.close();

  // 2. platform-quota-history-v1.sqlite
  const qDb = new DatabaseSync(path.join(dir, 'platform-quota-history-v1.sqlite'));
  qDb.exec(`
    CREATE TABLE quota_observations (
      platform TEXT NOT NULL,
      account_id TEXT NOT NULL,
      account_created_at INTEGER NOT NULL,
      metric TEXT NOT NULL,
      label TEXT NOT NULL,
      observed_at INTEGER NOT NULL,
      remaining INTEGER NOT NULL,
      reset_at INTEGER,
      PRIMARY KEY(platform, account_id, account_created_at, metric, observed_at)
    ) WITHOUT ROWID;
  `);
  const insObs = qDb.prepare(`
    INSERT INTO quota_observations (platform, account_id, account_created_at, metric, label, observed_at, remaining, reset_at)
    VALUES ('antigravity', ?, 1796300000, ?, ?, ?, ?, ?)
  `);

  const tOld = 1796370000000;
  const tNew = 1796378000000;
  const reset5h = 1796396000000;
  const resetWeekly = 1796810000000;

  // Alpha: older observation (should be superseded by tNew), Claude weekly = 0 & 3p-5h reset_at = null -> blockedByWeekly
  insObs.run('acc-alpha-0001', 'gemini-5h', 'Five Hour Limit Remaining', tOld, 40, reset5h);
  insObs.run('acc-alpha-0001', 'gemini-5h', 'Five Hour Limit Remaining', tNew, 84, reset5h);
  insObs.run('acc-alpha-0001', 'gemini-weekly', 'Weekly Limit Remaining', tNew, 91, resetWeekly);
  insObs.run('acc-alpha-0001', '3p-5h', 'Five Hour Limit Remaining', tNew, 100, null);
  insObs.run('acc-alpha-0001', '3p-weekly', 'Weekly Limit Remaining', tNew, 0, resetWeekly);
  insObs.run('acc-alpha-0001', 'gemini-4-hydrogen-high', 'Gemini 4 Hydrogen (High)', tNew, 84, reset5h);
  insObs.run('acc-alpha-0001', 'claude-opus-5-5-high', 'Claude Opus 5.5 (High)', tNew, 100, null);

  // Beta: both Gemini & Claude available
  insObs.run('acc-beta-0002', 'gemini-5h', 'Five Hour Limit Remaining', tNew, 72, reset5h);
  insObs.run('acc-beta-0002', 'gemini-weekly', 'Weekly Limit Remaining', tNew, 86, resetWeekly);
  insObs.run('acc-beta-0002', '3p-5h', 'Five Hour Limit Remaining', tNew, 95, reset5h);
  insObs.run('acc-beta-0002', '3p-weekly', 'Weekly Limit Remaining', tNew, 12, resetWeekly);
  insObs.run('acc-beta-0002', 'gemini-4-hydrogen-high', 'Gemini 4 Hydrogen (High)', tNew, 72, reset5h);
  insObs.run('acc-beta-0002', 'gemini-4-neon-high', 'Gemini 4 Neon (High)', tNew, 72, reset5h);
  insObs.run('acc-beta-0002', 'claude-opus-5-5-high', 'Claude Opus 5.5 (High)', tNew, 95, reset5h);
  insObs.run('acc-beta-0002', 'claude-sonnet-5.5-(high)', 'Claude Sonnet 5.5 (High)', tNew, 95, reset5h);

  // Free account ('acc-free-0003'): no gemini-5h / gemini-weekly observations -> needs_verification
  qDb.close();

  // 3. codex_accounts.sqlite + codex-quota-history-v1.sqlite
  const cxDb = new DatabaseSync(path.join(dir, 'codex_accounts.sqlite'));
  cxDb.exec(`
    CREATE TABLE summaries (
      source INTEGER NOT NULL,
      position INTEGER NOT NULL,
      account_id TEXT NOT NULL,
      email TEXT NOT NULL,
      name TEXT,
      created_at INTEGER NOT NULL,
      last_used INTEGER NOT NULL,
      plan_type TEXT,
      subscription_active_until TEXT,
      PRIMARY KEY(source, position)
    );
    CREATE TABLE account_index_state (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
      state TEXT NOT NULL
    );
  `);
  cxDb
    .prepare(
      'INSERT INTO summaries (source, position, account_id, email, name, created_at, last_used, plan_type, subscription_active_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(1, 0, 'cx-plus-0001', 'codex.team@example.com', 'Codex Team', 1796333000, 1796333691, 'chatgptplusplan', '2027-01-02T03:50:21Z');
  cxDb
    .prepare('INSERT INTO account_index_state (singleton, state) VALUES (1, ?)')
    .run(JSON.stringify({ current_id: 'cx-plus-0001' }));
  cxDb.close();

  const cxQDb = new DatabaseSync(path.join(dir, 'codex-quota-history-v1.sqlite'));
  cxQDb.exec(`
    CREATE TABLE quota_samples (
      account_id TEXT NOT NULL,
      identity TEXT NOT NULL,
      minute INTEGER NOT NULL,
      observed_at INTEGER NOT NULL,
      short_remaining INTEGER,
      weekly_remaining INTEGER,
      PRIMARY KEY(account_id, identity, minute)
    );
  `);
  const insCx = cxQDb.prepare(
    'INSERT INTO quota_samples (account_id, identity, minute, observed_at, short_remaining, weekly_remaining) VALUES (?, ?, ?, ?, ?, ?)'
  );
  insCx.run('cx-plus-0001', 'id-hash', 100, tOld, 25, 30);
  insCx.run('cx-plus-0001', 'id-hash', 101, tNew, 68, 75);
  cxQDb.close();

  return dir;
}

function createVscdbFixture({ email, name, tierString, secretApiKey }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vscdb-fixture-'));
  const file = path.join(dir, 'state.vscdb');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);');
  const protoB64 = tierString ? Buffer.from(`\x0a\x12${tierString}`, 'latin1').toString('base64') : '';
  const authPayload = JSON.stringify({
    name,
    email,
    apiKey: secretApiKey,
    userStatusProtoBinaryBase64: protoB64,
  });
  const ins = db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)');
  ins.run('antigravityAuthStatus', authPayload);
  ins.run('antigravityUnifiedStateSync.oauthToken', 'CANARY_VSCDB_OAUTH_SECRET_DO_NOT_READ');
  db.close();
  return file;
}

test('Cockpit SQLite discovery reads 3 AG accounts + Codex, enforces blockedByWeekly & needs_verification, and routes per-email prompts', async () => {
  const cockpitDir = createCockpitFixture();
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ck-proj-'));

  const catalog = await status.resolveNickCatalog([], { capturedAt: '2026-12-05T00:00:00Z', models: [] }, {
    cockpitDir,
    byomAccounts: { ok: true, accounts: [] },
  });

  // Ensure canary secrets from cockpitDir were never read or serialized
  const dumped = JSON.stringify(catalog);
  assert.ok(!dumped.includes('CANARY_STORAGE_MASTER_SECRET_DO_NOT_READ'));
  assert.ok(!dumped.includes('CANARY_ENCRYPTED_REFRESH_SECRET_DO_NOT_READ'));

  // 1) Current Antigravity account merged into `ag-default`
  const agCurrent = catalog.find((n) => n.id === 'ag-default');
  assert.ok(agCurrent, 'ag-default must exist');
  assert.strictEqual(agCurrent.email, 'alpha.ultra@example.com');
  assert.strictEqual(agCurrent.accountName, 'Alpha Lead');
  assert.strictEqual(agCurrent.source, 'cockpit');
  assert.strictEqual(agCurrent.planTier, 'ULTRA');
  assert.strictEqual(agCurrent.isCurrent, true);
  assert.strictEqual(agCurrent.readyState, 'ready');
  assert.strictEqual(agCurrent.isReady, true);
  assert.strictEqual(agCurrent.verifyUrl, null);
  assert.strictEqual(Array.isArray(agCurrent.quotaGrid), true);
  assert.strictEqual(agCurrent.quotaGrid.length, 4);
  assert.strictEqual(agCurrent.quotaGrid[0].key, 'gemini-5h');
  assert.strictEqual(agCurrent.quotaGrid[0].pct, 84);
  assert.strictEqual(agCurrent.quotaGrid[1].key, 'gemini-weekly');
  assert.strictEqual(agCurrent.quotaGrid[1].pct, 91);
  assert.strictEqual(agCurrent.quotaGrid[2].key, 'claude-5h');
  assert.strictEqual(agCurrent.quotaGrid[2].pct, null);
  assert.strictEqual(agCurrent.quotaGrid[2].blockedByWeekly, true);
  assert.strictEqual(agCurrent.quotaGrid[2].note, 'Đã đạt giới hạn tuần');
  assert.strictEqual(agCurrent.quotaGrid[3].key, 'claude-weekly');
  assert.strictEqual(agCurrent.quotaGrid[3].pct, 0);
  assert.strictEqual(agCurrent.totalQuotaScore, 175); // 84 + 91 + 0
  assert.ok(agCurrent.availableModels.some((m) => m.id === 'gemini-4-hydrogen-high'));
  assert.ok(!agCurrent.availableModels.some((m) => m.id === 'claude-opus-5-5-high'), 'Claude blocked by weekly=0 on Alpha');

  // 2) Second ULTRA account auto-discovered as isolated `ag-ck-*` nick
  const agBeta = catalog.find((n) => n.id === 'ag-ck-accbeta0002');
  assert.ok(agBeta, 'Second Cockpit AG account must auto-generate ag-ck-accbeta0002');
  assert.strictEqual(agBeta.email, 'beta.ultra@example.com');
  assert.strictEqual(agBeta.label, 'beta.ultra@example.com');
  assert.strictEqual(agBeta.authMode, 'ag-profile');
  assert.strictEqual(agBeta.builtIn, true);
  assert.strictEqual(agBeta.planTier, 'ULTRA');
  assert.strictEqual(agBeta.isCurrent, false);
  assert.strictEqual(agBeta.readyState, 'ready');
  assert.strictEqual(agBeta.isReady, true);
  assert.strictEqual(agBeta.canPin, true);
  assert.strictEqual(agBeta.quotaGrid[2].pct, 95);
  assert.strictEqual(agBeta.quotaGrid[2].blockedByWeekly, false);
  assert.strictEqual(agBeta.quotaGrid[3].pct, 12);
  assert.ok(agBeta.availableModels.some((m) => m.id === 'claude-opus-5-5-high'));
  assert.ok(agBeta.availableModels.some((m) => m.id === 'claude-sonnet-5-5-high'));

  // 3) Third FREE account marked `needs_verification` and blocked from dispatch
  const agFree = catalog.find((n) => n.id === 'ag-ck-accfree0003');
  assert.ok(agFree, 'Third Cockpit AG account must exist');
  assert.strictEqual(agFree.email, 'free.verify@example.com');
  assert.strictEqual(agFree.planTier, 'FREE');
  assert.strictEqual(agFree.readyState, 'needs_verification');
  assert.strictEqual(agFree.isReady, false);
  assert.strictEqual(agFree.loggedIn, false);
  assert.strictEqual(agFree.canPin, false);
  assert.strictEqual(agFree.quotaGrid, null);
  assert.strictEqual(agFree.totalQuotaScore, -1);
  assert.strictEqual(agFree.verifyUrl, 'https://accounts.google.com/AccountChooser');
  assert.deepStrictEqual(agFree.availableModels, []);

  // 4) Codex account merged into `codex-default` with 2-cell quotaGrid
  const cxMain = catalog.find((n) => n.id === 'codex-default');
  assert.ok(cxMain, 'codex-default must exist');
  assert.strictEqual(cxMain.email, 'codex.team@example.com');
  assert.strictEqual(cxMain.planTier, 'PLUS');
  assert.strictEqual(cxMain.isCurrent, true);
  assert.strictEqual(cxMain.isReady, true);
  assert.strictEqual(cxMain.quotaGrid.length, 2);
  assert.strictEqual(cxMain.quotaGrid[0].label, 'Codex · 5h');
  assert.strictEqual(cxMain.quotaGrid[0].pct, 68);
  assert.strictEqual(cxMain.quotaGrid[1].label, 'Codex · Weekly');
  assert.strictEqual(cxMain.quotaGrid[1].pct, 75);

  // 5) store.availableNickModels preserves Cockpit metadata and omits needs_verification nicks
  const readyNicks = store.availableNickModels(catalog);
  assert.ok(!readyNicks.some((n) => n.id === 'ag-ck-accfree0003'));
  const readyBeta = readyNicks.find((n) => n.id === 'ag-ck-accbeta0002');
  assert.ok(readyBeta);
  assert.strictEqual(readyBeta.email, 'beta.ultra@example.com');
  assert.strictEqual(readyBeta.planTier, 'ULTRA');
  assert.strictEqual(readyBeta.isReady, true);
  assert.strictEqual(Array.isArray(readyBeta.quotaGrid), true);

  // 6) validateTask blocks needs_verification account and exhausted Claude bucket on Alpha, allows Beta + Alpha + Codex
  const blockedVerifyTask = store.normalizeTask({
    title: 'Try unverified free nick',
    project: projDir,
    agents: [{ name: 'w-free', nickId: 'ag-ck-accfree0003', model: 'gemini-4-hydrogen-high', mission: 'Should fail' }],
  });
  const badVerify = store.validateTask(blockedVerifyTask, null, catalog);
  assert.strictEqual(badVerify.ok, false);
  assert.match(badVerify.errors.join('\n'), /xác minh web/i);

  const blockedClaudeAlpha = store.normalizeTask({
    title: 'Try Claude on weekly-exhausted Alpha',
    project: projDir,
    agents: [{ name: 'w-claude', nickId: 'ag-default', model: 'claude-opus-5-5-high', mission: 'Should fail' }],
  });
  const badClaude = store.validateTask(blockedClaudeAlpha, null, catalog);
  assert.strictEqual(badClaude.ok, false);
  assert.match(badClaude.errors.join('\n'), /hết lượt|không khả dụng/i);

  const validMultiEmailTask = store.normalizeTask({
    title: 'Multi Gmail Routing',
    project: projDir,
    agents: [
      { name: 'alpha-gem', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Backend API' },
      { name: 'beta-claude', nickId: 'ag-ck-accbeta0002', model: 'claude-opus-5-5-high', mission: 'UI Architecture' },
      { name: 'cx-worker', nickId: 'codex-default', model: cxMain.availableModels[0].id, mission: 'Test harness' },
    ],
  });
  const okRes = store.validateTask(validMultiEmailTask, null, catalog);
  assert.strictEqual(okRes.ok, true, okRes.errors.join('; '));

  // 7) Prompt includes explicit email in agent lines and AGY_EXECUTION_MANIFEST
  const promptText = prompt.buildTaskPrompt(validMultiEmailTask, 'models.json', catalog);
  assert.match(promptText, /\[Nick: Antigravity #1 \(Chính\) <alpha\.ultra@example\.com>/);
  assert.match(promptText, /\[Nick: beta\.ultra@example\.com \(`ag-ck-accbeta0002`/);
  assert.doesNotMatch(promptText, /beta\.ultra@example\.com <beta\.ultra@example\.com>/);
  assert.match(promptText, /"email":\s*"alpha\.ultra@example\.com"/);
  assert.match(promptText, /"email":\s*"beta\.ultra@example\.com"/);
  assert.match(promptText, /"email":\s*"codex\.team@example\.com"/);
});

test('saved ag-profile nick with matching email merges Cockpit quota instead of duplicating card', async () => {
  const cockpitDir = createCockpitFixture();
  const savedNick = store.normalizeNick({
    id: 'my-beta-window',
    label: 'Window #2 Beta',
    provider: 'antigravity',
    authMode: 'ag-profile',
    email: '  beta.ultra@example.com  ',
  });
  assert.strictEqual(savedNick.email, 'beta.ultra@example.com');

  const catalog = await status.resolveNickCatalog([savedNick], { models: [] }, {
    cockpitDir,
    byomAccounts: { ok: true, accounts: [] },
  });
  assert.strictEqual(catalog.filter((n) => n.email === 'beta.ultra@example.com').length, 1);
  const merged = catalog.find((n) => n.id === 'my-beta-window');
  assert.ok(merged, 'Saved nick should receive merged Cockpit metadata');
  assert.strictEqual(merged.planTier, 'ULTRA');
  assert.strictEqual(merged.isReady, true);
  assert.strictEqual(merged.quotaGrid[2].pct, 95);
});

test('readVscdbAccountMeta extracts email & tier without leaking apiKey and powers fallback 2x2 quotaGrid', async () => {
  const secretMarker = 'CANARY_VSCDB_APIKEY_SECRET_998877';
  const ultraVscdb = createVscdbFixture({
    email: 'local.ultra@example.com',
    name: 'Local Ultra User',
    tierString: 'g1-ultra-tier Google AI Ultra',
    secretApiKey: secretMarker,
  });
  const proVscdb = createVscdbFixture({
    email: 'local.pro@example.com',
    name: 'Local Pro User',
    tierString: 'g1-pro-tier',
    secretApiKey: secretMarker,
  });
  const freeVscdb = createVscdbFixture({
    email: 'local.free@example.com',
    name: 'Local Free User',
    tierString: 'free-tier',
    secretApiKey: secretMarker,
  });

  const metaUltra = status.readVscdbAccountMeta(ultraVscdb);
  assert.deepStrictEqual(metaUltra, {
    email: 'local.ultra@example.com',
    name: 'Local Ultra User',
    planTier: 'ULTRA',
  });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(metaUltra, 'apiKey'), false);
  assert.ok(!JSON.stringify(metaUltra).includes(secretMarker));
  assert.strictEqual(status.readVscdbAccountMeta(proVscdb).planTier, 'PRO');
  assert.strictEqual(status.readVscdbAccountMeta(freeVscdb).planTier, 'FREE');

  const emptyCockpitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-cockpit-'));
  const modelsPayload = {
    capturedAt: '2026-12-05T01:00:00Z',
    models: [
      {
        id: 'gemini-4-hydrogen-high',
        displayName: 'Gemini 4 Hydrogen (High)',
        quotaRemaining: '78%',
        quotaResets: '2026-12-05T05:00:00Z',
        weeklyRemaining: '90%',
        weeklyResets: '2026-12-10T00:00:00Z',
      },
      {
        id: 'claude-opus-5-5-high',
        displayName: 'Claude Opus 5.5 (High)',
        quotaRemaining: '60%',
        quotaResets: '2026-12-05T05:00:00Z',
        weeklyRemaining: '45%',
        weeklyResets: '2026-12-10T00:00:00Z',
      },
    ],
  };

  const catalog = await status.resolveNickCatalog([], modelsPayload, {
    cockpitDir: emptyCockpitDir,
    agDefaultLoggedIn: true,
    agDefaultVscdb: ultraVscdb,
    byomAccounts: { ok: true, accounts: [] },
  });

  const serialized = JSON.stringify(catalog);
  assert.ok(!serialized.includes(secretMarker), 'apiKey from state.vscdb must never appear in catalog');
  assert.ok(!serialized.includes('CANARY_VSCDB_OAUTH_SECRET_DO_NOT_READ'));

  const agDefault = catalog.find((n) => n.id === 'ag-default');
  assert.strictEqual(agDefault.email, 'local.ultra@example.com');
  assert.strictEqual(agDefault.planTier, 'ULTRA');
  assert.strictEqual(agDefault.source, 'local');
  assert.strictEqual(agDefault.quotaGrid.length, 4);
  assert.strictEqual(agDefault.quotaGrid[0].pct, 78);
  assert.strictEqual(agDefault.quotaGrid[1].pct, 90);
  assert.strictEqual(agDefault.quotaGrid[2].pct, 60);
  assert.strictEqual(agDefault.quotaGrid[3].pct, 45);
});

test('AGY_SELFTEST_DEMO_ACCOUNTS=1 returns clean @example.com demo accounts for selftest screenshots', async () => {
  const prev = process.env.AGY_SELFTEST_DEMO_ACCOUNTS;
  process.env.AGY_SELFTEST_DEMO_ACCOUNTS = '1';
  try {
    const catalog = await status.resolveNickCatalog([], { models: [] });
    const emails = catalog.map((n) => n.email).filter(Boolean);
    assert.deepStrictEqual(emails, [
      'team.alpha@example.com',
      'team.beta@example.com',
      'verify.free@example.com',
      'codex.plus@example.com',
    ]);
    for (const em of emails) {
      assert.match(em, /@example\.com$/);
    }

    const alpha = catalog.find((n) => n.email === 'team.alpha@example.com');
    const beta = catalog.find((n) => n.email === 'team.beta@example.com');
    const free = catalog.find((n) => n.email === 'verify.free@example.com');
    const codex = catalog.find((n) => n.email === 'codex.plus@example.com');

    assert.strictEqual(alpha.isCurrent, true);
    assert.strictEqual(alpha.isReady, true);
    assert.strictEqual(alpha.planTier, 'ULTRA');
    assert.strictEqual(alpha.quotaGrid[2].blockedByWeekly, true);

    assert.strictEqual(beta.isCurrent, false);
    assert.strictEqual(beta.isReady, true);
    assert.strictEqual(beta.planTier, 'ULTRA');
    assert.strictEqual(beta.quotaGrid[2].pct, 100);
    assert.strictEqual(beta.quotaGrid[3].pct, 4);

    assert.strictEqual(free.readyState, 'needs_verification');
    assert.strictEqual(free.isReady, false);
    assert.strictEqual(free.quotaGrid, null);

    assert.strictEqual(codex.planTier, 'PLUS');
    assert.strictEqual(codex.isReady, true);
    assert.strictEqual(codex.quotaGrid[0].pct, 64);
    assert.strictEqual(codex.quotaGrid[1].pct, 72);
  } finally {
    if (prev === undefined) delete process.env.AGY_SELFTEST_DEMO_ACCOUNTS;
    else process.env.AGY_SELFTEST_DEMO_ACCOUNTS = prev;
  }
});
