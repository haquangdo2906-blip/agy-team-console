'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

if (!process.env.AGY_TEAM_DATA) {
  process.env.AGY_TEAM_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-team-cockpit-test-'));
}

const store = require('../src/lib/store');
const status = require('../src/lib/status');
const prompt = require('../src/lib/prompt');
const cockpit = require('../src/lib/cockpit');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function sha16(id) {
  return crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 16);
}

function writeVscdbAt(filePath, { email, name, tierString, secretApiKey = 'CANARY_API_SECRET', asBlob = true, signedIn = true }) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB); DELETE FROM ItemTable;');
  const protoB64 = tierString ? Buffer.from(`\x0a\x12${tierString}`, 'latin1').toString('base64') : '';
  const authPayload = JSON.stringify({
    name,
    email,
    apiKey: secretApiKey,
    userStatusProtoBinaryBase64: protoB64,
  });
  const ins = db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)');
  ins.run('antigravityAuthStatus', asBlob ? Buffer.from(authPayload, 'utf8') : authPayload);
  if (signedIn) {
    ins.run(
      'antigravityUnifiedStateSync.oauthToken',
      asBlob ? Buffer.from('CANARY_VSCDB_OAUTH_SECRET_DO_NOT_READ', 'utf8') : 'CANARY_VSCDB_OAUTH_SECRET_DO_NOT_READ'
    );
  }
  db.close();
  return filePath;
}

function createVscdbFixture(opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vscdb-fixture-'));
  return writeVscdbAt(path.join(dir, 'state.vscdb'), opts);
}

function createCockpitFixture({ agCurrentId = 'acc-alpha-0001', cxCurrentId = 'cx-plus-0001' } = {}) {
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
    .run(JSON.stringify({ current_id: agCurrentId }));
  agDb.close();

  // 2. platform-quota-history-v1.sqlite (includes colliding account_id on another platform!)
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
    VALUES (?, ?, 1796300000, ?, ?, ?, ?, ?)
  `);

  const tOld = 1796370000000;
  const tNew = 1796378000000;
  const tNewerOtherPlatform = 1796385000000;
  const reset5h = 1796396000000;
  const resetWeekly = 1796810000000;

  // Alpha: older observation superseded by tNew; Claude weekly = 0 -> blockedByWeekly & claude models excluded from availableModels
  insObs.run('antigravity', 'acc-alpha-0001', 'gemini-5h', 'Five Hour Limit Remaining', tOld, 40, reset5h);
  insObs.run('antigravity', 'acc-alpha-0001', 'gemini-5h', 'Five Hour Limit Remaining', tNew, 84, reset5h);
  insObs.run('antigravity', 'acc-alpha-0001', 'gemini-weekly', 'Weekly Limit Remaining', tNew, 91, resetWeekly);
  insObs.run('antigravity', 'acc-alpha-0001', '3p-5h', 'Five Hour Limit Remaining', tNew, 100, reset5h);
  insObs.run('antigravity', 'acc-alpha-0001', '3p-weekly', 'Weekly Limit Remaining', tNew, 0, resetWeekly);
  insObs.run('antigravity', 'acc-alpha-0001', 'gemini-4-hydrogen-high', 'Gemini 4 Hydrogen (High)', tNew, 84, reset5h);
  insObs.run('antigravity', 'acc-alpha-0001', 'claude-opus-5-5-high', 'Claude Opus 5.5 (High)', tNew, 100, reset5h);

  // Colliding account_id on a DIFFERENT platform ('cursor') with newer timestamp MUST BE IGNORED!
  insObs.run('cursor', 'acc-alpha-0001', 'gemini-5h', 'Wrong Platform Metric', tNewerOtherPlatform, 11, reset5h);
  insObs.run('cursor', 'acc-free-0003', 'gemini-5h', 'Wrong Platform Should Not Verify Free', tNewerOtherPlatform, 99, reset5h);

  // Beta: both Gemini & Claude available
  insObs.run('antigravity', 'acc-beta-0002', 'gemini-5h', 'Five Hour Limit Remaining', tNew, 72, reset5h);
  insObs.run('antigravity', 'acc-beta-0002', 'gemini-weekly', 'Weekly Limit Remaining', tNew, 86, resetWeekly);
  insObs.run('antigravity', 'acc-beta-0002', '3p-5h', 'Five Hour Limit Remaining', tNew, 95, reset5h);
  insObs.run('antigravity', 'acc-beta-0002', '3p-weekly', 'Weekly Limit Remaining', tNew, 12, resetWeekly);
  insObs.run('antigravity', 'acc-beta-0002', 'gemini-4-hydrogen-high', 'Gemini 4 Hydrogen (High)', tNew, 72, reset5h);
  insObs.run('antigravity', 'acc-beta-0002', 'gemini-4-neon-high', 'Gemini 4 Neon (High)', tNew, 72, reset5h);
  insObs.run('antigravity', 'acc-beta-0002', 'claude-opus-5-5-high', 'Claude Opus 5.5 (High)', tNew, 95, reset5h);
  insObs.run('antigravity', 'acc-beta-0002', 'claude-sonnet-5.5-(high)', 'Claude Sonnet 5.5 (High)', tNew, 95, reset5h);

  // Free account ('acc-free-0003'): no 'antigravity' gemini-5h / gemini-weekly observations -> needs_verification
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
    .run(JSON.stringify({ current_id: cxCurrentId }));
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

test('Cockpit isolation & switch-pinning: cockpitReady enables canSwitchAndPin, wrong email blocks both, matching vscdb enables parallel pin', async () => {
  const cockpitDir = createCockpitFixture();
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ck-proj-'));
  const expectedBetaId = `ag-ck-${sha16('acc-beta-0002')}`;
  const expectedFreeId = `ag-ck-${sha16('acc-free-0003')}`;

  // Phase A: Beta's isolated profileDir is EMPTY (not yet opened/logged in), but Cockpit verified it -> canSwitchAndPin=true!
  const catEmpty = await status.resolveNickCatalog([], { capturedAt: '2026-12-05T00:00:00Z', models: [] }, {
    cockpitDir,
    agDefaultLoggedIn: true,
    codexDefaultLoggedIn: true,
  });

  // Canary secrets in cockpitDir must never be read or leaked
  const dumped = JSON.stringify(catEmpty);
  assert.ok(!dumped.includes('CANARY_STORAGE_MASTER_SECRET_DO_NOT_READ'));
  assert.ok(!dumped.includes('CANARY_ENCRYPTED_REFRESH_SECRET_DO_NOT_READ'));

  // 1) Current Antigravity account merged into `ag-default` (3p-weekly=0 blocks Claude even when 3p-5h had reset_at!)
  const agCurrent = catEmpty.find((n) => n.id === 'ag-default');
  assert.ok(agCurrent);
  assert.strictEqual(agCurrent.email, 'alpha.ultra@example.com');
  assert.strictEqual(agCurrent.planTier, 'ULTRA');
  assert.strictEqual(agCurrent.isCurrent, true);
  assert.strictEqual(agCurrent.cockpitReady, true);
  assert.strictEqual(agCurrent.isReady, true);
  assert.strictEqual(agCurrent.canActivate, true);
  assert.strictEqual(agCurrent.readyQuotaPct, 84);
  assert.strictEqual(agCurrent.quotaGrid[0].pct, 84, 'Must read antigravity platform=84, ignoring cursor platform=11');
  assert.strictEqual(agCurrent.quotaGrid[2].blockedByWeekly, true);
  assert.strictEqual(agCurrent.quotaGrid[2].note, 'Đã đạt giới hạn tuần');
  assert.strictEqual(agCurrent.totalQuotaScore, 175);
  const alphaClaude = agCurrent.models.find((m) => m.id === 'claude-opus-5-5-high');
  assert.ok(alphaClaude, 'ULTRA models list includes Claude Opus 5.5');
  assert.strictEqual(alphaClaude.weeklyRemaining, '0%');
  assert.strictEqual(alphaClaude.weeklyPercent, 0);
  assert.ok(!agCurrent.availableModels.some((m) => /claude/i.test(m.id)), 'Claude with 3p-weekly=0% must be excluded from availableModels');
  assert.ok(agCurrent.availableModels.some((m) => /gemini-4-hydrogen-high/i.test(m.id)), 'Gemini with 84% remains available');

  // 2) Beta has deterministic sha256 ID; with empty profileDir: loggedIn=false, canPin=false, BUT canSwitchAndPin=true, canAutoSeedWindow=true & isReady=true!
  const betaEmpty = catEmpty.find((n) => n.id === expectedBetaId);
  assert.ok(betaEmpty, `Expected deterministic ID ${expectedBetaId}`);
  assert.strictEqual(betaEmpty.email, 'beta.ultra@example.com');
  assert.strictEqual(betaEmpty.readyState, 'ready');
  assert.strictEqual(betaEmpty.cockpitReady, true);
  assert.strictEqual(betaEmpty.loggedIn, false);
  assert.strictEqual(betaEmpty.canPin, false);
  assert.strictEqual(betaEmpty.canSwitchAndPin, true);
  assert.strictEqual(betaEmpty.canAutoSeedWindow, true);
  assert.strictEqual(betaEmpty.canActivate, true);
  assert.strictEqual(betaEmpty.isReady, true);
  assert.strictEqual(betaEmpty.readyQuotaPct, 95);
  assert.strictEqual(betaEmpty.quotaGrid[2].pct, 95);
  assert.strictEqual(betaEmpty.totalQuotaScore, 265);

  // Dispatching ONLY Beta (`distinctAgNickIds.size === 1`) via canSwitchAndPin maps unlogged Beta to `swarm_worker`
  const switchDispatchTask = store.normalizeTask({
    title: 'Dispatch via Cockpit auto-switch',
    project: projDir,
    agents: [{ name: 'w-beta', nickId: expectedBetaId, model: 'claude-opus-5-5-high', mission: 'Auto-switch via Cockpit' }],
  });
  assert.strictEqual(store.validateTask(switchDispatchTask, null, catEmpty).ok, true);
  const switchPrompt = prompt.buildTaskPrompt(switchDispatchTask, 'models.json', catEmpty);
  assert.match(switchPrompt, /"launchMechanism":\s*"swarm_worker"/);
  assert.strictEqual(prompt.buildSecondaryAgPrompt(switchDispatchTask, 'models.json', catEmpty), null);

  // Pairing `ag-default` + Cockpit Beta (`cockpitReady: true`, `canAutoSeedWindow: true`) in Option 1:
  // validation ALLOWS automatic parallel multi-window dispatch via OAuth token seeding!
  const dualUnloggedCockpitTask = store.normalizeTask({
    title: 'Dual Google Accounts with Auto-Seedable Cockpit Beta',
    project: projDir,
    agents: [
      { name: 'w-alpha', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Main window task' },
      { name: 'w-beta', nickId: expectedBetaId, model: 'claude-opus-5-5-high', mission: 'Secondary isolated window task' },
    ],
  });
  const dualVal = store.validateTask(dualUnloggedCockpitTask, null, catEmpty);
  assert.strictEqual(dualVal.ok, true, dualVal.errors.join('; '));
  assert.strictEqual(dualVal.distinctAgCount, 2);
  assert.strictEqual(dualVal.hasSecondaryAgWindow, true);
  const dualUnloggedPrompt = prompt.buildTaskPrompt(dualUnloggedCockpitTask, 'models.json', catEmpty);
  const dualManifest = JSON.parse(dualUnloggedPrompt.match(/AGY_EXECUTION_MANIFEST:\s*```json\s*([\s\S]*?)\s*```/)[1]);
  assert.strictEqual(dualManifest.agents.find((a) => a.name === 'w-alpha').launchMechanism, 'swarm_worker');
  assert.strictEqual(dualManifest.agents.find((a) => a.name === 'w-beta').launchMechanism, 'ag_isolated_instance');
  const betaSecPrompt = prompt.buildSecondaryAgPrompt(dualUnloggedCockpitTask, 'models.json', catEmpty);
  assert.ok(betaSecPrompt && betaSecPrompt.includes('@w-beta') && !betaSecPrompt.includes('@w-alpha'));
  assert.match(betaSecPrompt, /beta\.ultra@example\.com/);

  // Negative guards: needs_verification, exhausted, and unlogged local profile without Cockpit MUST still be blocked!
  const dualNeedsVerifyTask = store.normalizeTask({
    title: 'Dual with Free Unverified',
    project: projDir,
    agents: [
      { name: 'w-alpha', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Main' },
      { name: 'w-free', nickId: expectedFreeId, model: 'gemini-3-flash', mission: 'Blocked unverified' },
    ],
  });
  const verifyBlocked = store.validateTask(dualNeedsVerifyTask, null, catEmpty);
  assert.strictEqual(verifyBlocked.ok, false);
  assert.ok(verifyBlocked.errors.some((e) => /xác minh web/.test(e)));

  const exhaustedAndLocalCatalog = [
    ...catEmpty,
    {
      ...betaEmpty,
      id: 'ag-ck-exhausted',
      email: 'exhausted.ck@example.com',
      readyState: 'exhausted',
      isReady: false,
      canAutoSeedWindow: false,
    },
    {
      id: 'ag-local-unlogged',
      label: 'Local Unlogged AG',
      email: 'local.unlogged@example.com',
      provider: 'antigravity',
      authMode: 'ag-profile',
      profileDir: store.nickProfileDir('ag-local-unlogged'),
      cockpitAccountId: null,
      cockpitReady: false,
      canAutoSeedWindow: false,
      canSwitchAndPin: false,
      readyState: 'ready',
      isReady: false,
      loggedIn: false,
      canPin: false,
      models: [{ id: 'gemini-4-hydrogen-high' }],
      availableModels: [{ id: 'gemini-4-hydrogen-high' }],
    },
  ];
  const exhaustedBlocked = store.validateTask(
    store.normalizeTask({
      title: 'Dual with Exhausted Cockpit',
      project: projDir,
      agents: [
        { name: 'w-alpha', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Main' },
        { name: 'w-ex', nickId: 'ag-ck-exhausted', model: 'claude-opus-5-5-high', mission: 'Blocked exhausted' },
      ],
    }),
    null,
    exhaustedAndLocalCatalog
  );
  assert.strictEqual(exhaustedBlocked.ok, false);
  assert.ok(exhaustedBlocked.errors.some((e) => /hết lượt/.test(e)));

  const localUnloggedBlocked = store.validateTask(
    store.normalizeTask({
      title: 'Dual with Unlogged Local Profile',
      project: projDir,
      agents: [
        { name: 'w-alpha', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Main' },
        { name: 'w-loc', nickId: 'ag-local-unlogged', model: 'gemini-4-hydrogen-high', mission: 'Blocked local' },
      ],
    }),
    null,
    exhaustedAndLocalCatalog
  );
  assert.strictEqual(localUnloggedBlocked.ok, false);
  assert.ok(localUnloggedBlocked.errors.some((e) => /cửa sổ phụ/.test(e)));

  // 3) Free account without gemini-5h/gemini-weekly stays needs_verification with 0 models
  const agFree = catEmpty.find((n) => n.id === expectedFreeId);
  assert.ok(agFree);
  assert.strictEqual(agFree.readyState, 'needs_verification');
  assert.strictEqual(agFree.cockpitReady, false);
  assert.strictEqual(agFree.isReady, false);
  assert.strictEqual(agFree.canPin, false);
  assert.strictEqual(agFree.canSwitchAndPin, false);
  assert.strictEqual(agFree.readyQuotaPct, 0);
  assert.deepStrictEqual(agFree.models, []);
  assert.deepStrictEqual(agFree.availableModels, []);
  assert.strictEqual(agFree.totalQuotaScore, -1);

  // Phase B: Beta's isolated profileDir has a state.vscdb signed into the WRONG email -> blocks BOTH canPin & canSwitchAndPin!
  const betaVscdbPath = path.join(betaEmpty.profileDir, 'User', 'globalStorage', 'state.vscdb');
  writeVscdbAt(betaVscdbPath, {
    email: 'wrong.person@example.com',
    name: 'Wrong Account',
    tierString: 'g1-pro-tier',
    asBlob: true,
    signedIn: true,
  });

  const catWrongEmail = await status.resolveNickCatalog([], { models: [] }, {
    cockpitDir,
    agDefaultLoggedIn: true,
  });
  const betaWrong = catWrongEmail.find((n) => n.id === expectedBetaId);
  assert.strictEqual(betaWrong.loggedIn, true);
  assert.strictEqual(betaWrong.canPin, false);
  assert.strictEqual(betaWrong.canSwitchAndPin, false);
  assert.strictEqual(betaWrong.isReady, false);
  assert.strictEqual(betaWrong.readyQuotaPct, 0);
  assert.match(betaWrong.pinReason, /email khác \(wrong\.person@example\.com\)/i);

  const wrongEmailValidation = store.validateTask(switchDispatchTask, null, catWrongEmail);
  assert.strictEqual(wrongEmailValidation.ok, false);
  assert.match(wrongEmailValidation.errors.join('\n'), /wrong\.person@example\.com/);

  const wrongEmailDualValidation = store.validateTask(dualUnloggedCockpitTask, null, catWrongEmail);
  assert.strictEqual(wrongEmailDualValidation.ok, false);
  assert.match(wrongEmailDualValidation.errors.join('\n'), /wrong\.person@example\.com/);

  // Phase C: Beta's isolated profileDir is signed into the MATCHING email (`beta.ultra@example.com`) -> parallel ag_isolated_instance!
  writeVscdbAt(betaVscdbPath, {
    email: 'beta.ultra@example.com',
    name: 'Beta Runner',
    tierString: 'g1-ultra-tier',
    asBlob: true,
    signedIn: true,
  });

  const catReady = await status.resolveNickCatalog([], { models: [] }, {
    cockpitDir,
    agDefaultLoggedIn: true,
    codexDefaultLoggedIn: true,
  });
  const betaReady = catReady.find((n) => n.id === expectedBetaId);
  assert.strictEqual(betaReady.loggedIn, true);
  assert.strictEqual(betaReady.canPin, true);
  assert.strictEqual(betaReady.canSwitchAndPin, true);
  assert.strictEqual(betaReady.isReady, true);
  assert.strictEqual(betaReady.cockpitReady, true);
  assert.ok(betaReady.availableModels.some((m) => m.id === 'claude-opus-5-5-high'));

  const cxMain = catReady.find((n) => n.id === 'codex-default');
  assert.strictEqual(cxMain.provider, 'gpt');
  assert.strictEqual(cxMain.email, 'codex.team@example.com');
  assert.strictEqual(cxMain.planTier, 'PLUS');
  assert.strictEqual(cxMain.isReady, true);
  assert.strictEqual(cxMain.readyQuotaPct, 68);
  assert.strictEqual(cxMain.quotaGrid[0].label, 'GPT · Codex · 5h');
  assert.strictEqual(cxMain.quotaGrid[1].label, 'GPT · Codex · Weekly');
  assert.deepStrictEqual(
    cxMain.models.map((m) => m.id),
    ['gpt-5.3-codex', 'gpt-5.2-codex', 'gpt-5.2', 'codex-mini-latest']
  );

  const validMultiEmailTask = store.normalizeTask({
    title: 'Verified Multi Gmail Routing',
    project: projDir,
    agents: [
      { name: 'alpha-gem', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Backend API' },
      { name: 'beta-claude', nickId: expectedBetaId, model: 'claude-opus-5-5-high', mission: 'UI Architecture' },
      { name: 'cx-worker', nickId: 'codex-default', model: 'gpt-5.3-codex', mission: 'Test harness' },
    ],
  });
  const okRes = store.validateTask(validMultiEmailTask, null, catReady);
  assert.strictEqual(okRes.ok, true, okRes.errors.join('; '));

  const promptText = prompt.buildTaskPrompt(validMultiEmailTask, 'models.json', catReady);
  assert.match(promptText, /\[Nick: Antigravity #1 \(Chính\) <alpha\.ultra@example\.com>/);
  assert.match(promptText, new RegExp(`\\[Nick: beta\\.ultra@example\\.com \\(\`${expectedBetaId}\``));
  assert.match(promptText, /"launchMechanism":\s*"ag_isolated_instance"/);
  assert.match(promptText, /"email":\s*"alpha\.ultra@example\.com"/);
  assert.match(promptText, /"email":\s*"beta\.ultra@example\.com"/);
  assert.match(promptText, /"email":\s*"codex\.team@example\.com"/);
  assert.doesNotMatch(promptText, /byom/i);

  // Saved ag-profile nick with matching email deduplicates card
  const savedNick = store.normalizeNick({
    id: 'saved-beta-win',
    label: 'Saved Beta Window',
    provider: 'antigravity',
    authMode: 'ag-profile',
    email: 'beta.ultra@example.com',
  });
  const catSavedUnlogged = await status.resolveNickCatalog([savedNick], { models: [] }, {
    cockpitDir,
    agDefaultLoggedIn: true,
  });
  assert.strictEqual(catSavedUnlogged.filter((n) => n.email === 'beta.ultra@example.com').length, 1);
  const mergedUnlogged = catSavedUnlogged.find((n) => n.id === 'saved-beta-win');
  assert.strictEqual(mergedUnlogged.cockpitReady, true);
  assert.strictEqual(mergedUnlogged.loggedIn, false);
  assert.strictEqual(mergedUnlogged.canPin, false);
  assert.strictEqual(mergedUnlogged.canSwitchAndPin, true);
});

test('default session identity guard: ag-default and codex-default never merge mismatched email or stale current_id', async () => {
  const cockpitDir = createCockpitFixture({ agCurrentId: 'acc-alpha-0001', cxCurrentId: 'cx-plus-0001' });
  const primaryVscdb = createVscdbFixture({
    email: 'local.primary@example.com',
    name: 'Local Primary',
    tierString: 'g1-pro-tier',
    asBlob: true,
    signedIn: true,
  });
  const codexAuthDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-auth-'));
  const codexAuthFile = path.join(codexAuthDir, 'auth.json');
  fs.writeFileSync(codexAuthFile, JSON.stringify({ email: 'local.codex@example.com' }), 'utf8');

  const catalog = await status.resolveNickCatalog([], { models: [] }, {
    cockpitDir,
    agDefaultVscdb: primaryVscdb,
    codexDefaultAuthFile: codexAuthFile,
  });

  const agDefault = catalog.find((n) => n.id === 'ag-default');
  assert.strictEqual(agDefault.email, 'local.primary@example.com');
  assert.strictEqual(agDefault.planTier, 'PRO');
  assert.strictEqual(agDefault.source, 'local');

  const alphaCk = catalog.find((n) => n.id === `ag-ck-${sha16('acc-alpha-0001')}`);
  assert.ok(alphaCk, 'Unmatched Cockpit current_id account must be emitted as ag-ck-<hash16>');
  assert.strictEqual(alphaCk.email, 'alpha.ultra@example.com');
  assert.strictEqual(alphaCk.cockpitReady, true);

  const cxDefault = catalog.find((n) => n.id === 'codex-default');
  assert.strictEqual(cxDefault.provider, 'gpt');
  assert.strictEqual(cxDefault.email, 'local.codex@example.com');
  assert.strictEqual(cxDefault.source, 'local');
  const cxCk = catalog.find((n) => n.id === `cx-ck-${sha16('cx-plus-0001')}`);
  assert.ok(cxCk, 'Unmatched Cockpit Codex account must be emitted as cx-ck-<hash16>');
  assert.strictEqual(cxCk.provider, 'gpt');
  assert.strictEqual(cxCk.email, 'codex.team@example.com');
  assert.strictEqual(cxCk.cockpitReady, true);
  assert.strictEqual(cxCk.canPin, false, 'Empty CODEX_HOME for cx-ck-* must not be pinnable yet');
  assert.strictEqual(cxCk.canSwitchAndPin, false);

  const staleDir = createCockpitFixture({ agCurrentId: 'missing-stale-id', cxCurrentId: 'missing-cx-id' });
  const staleCatalog = await status.resolveNickCatalog([], { models: [] }, {
    cockpitDir: staleDir,
    agDefaultLoggedIn: true,
    codexDefaultLoggedIn: true,
  });
  assert.strictEqual(staleCatalog.find((n) => n.id === 'ag-default').source, 'local');
  assert.strictEqual(staleCatalog.find((n) => n.id === 'codex-default').source, 'local');
  assert.ok(staleCatalog.some((n) => n.id === `ag-ck-${sha16('acc-alpha-0001')}`));
});

test('readVscdbAccountMeta decodes Buffer/Uint8Array BLOBs without leaking apiKey and powers fallback 2x2 quotaGrid', async () => {
  const secretMarker = 'CANARY_VSCDB_APIKEY_SECRET_998877';
  const ultraBlobVscdb = createVscdbFixture({
    email: 'local.ultra@example.com',
    name: 'Local Ultra Blob',
    tierString: 'g1-ultra-tier Google AI Ultra',
    secretApiKey: secretMarker,
    asBlob: true,
  });
  const proTextVscdb = createVscdbFixture({
    email: 'local.pro@example.com',
    name: 'Local Pro Text',
    tierString: 'g1-pro-tier',
    secretApiKey: secretMarker,
    asBlob: false,
  });

  const metaUltra = status.readVscdbAccountMeta(ultraBlobVscdb);
  assert.deepStrictEqual(metaUltra, {
    email: 'local.ultra@example.com',
    name: 'Local Ultra Blob',
    planTier: 'ULTRA',
  });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(metaUltra, 'apiKey'), false);
  assert.ok(!JSON.stringify(metaUltra).includes(secretMarker));
  assert.strictEqual(status.readVscdbAccountMeta(proTextVscdb).planTier, 'PRO');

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
    agDefaultVscdb: ultraBlobVscdb,
  });

  const serialized = JSON.stringify(catalog);
  assert.ok(!serialized.includes(secretMarker), 'apiKey from state.vscdb must never appear in catalog');
  assert.ok(!serialized.includes('CANARY_VSCDB_OAUTH_SECRET_DO_NOT_READ'));

  const agDefault = catalog.find((n) => n.id === 'ag-default');
  assert.strictEqual(agDefault.email, 'local.ultra@example.com');
  assert.strictEqual(agDefault.planTier, 'ULTRA');
  assert.strictEqual(agDefault.quotaGrid.length, 4);
  assert.strictEqual(agDefault.quotaGrid[0].pct, 78);
  assert.strictEqual(agDefault.quotaGrid[3].pct, 45);
});

test('buildSecondaryAgPrompt separates multiple ag-profile nicks into distinct per-window blocks and supports targetNickId', () => {
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-sec-prompt-'));
  const catalog = [
    {
      id: 'ag-default',
      label: 'Antigravity #1 (Chính)',
      email: 'main.lead@example.com',
      provider: 'antigravity',
      authMode: 'ag-default',
      loggedIn: true,
      canPin: true,
    },
    {
      id: 'ag-win-two',
      label: 'Window Two',
      email: 'second.window@example.com',
      provider: 'antigravity',
      authMode: 'ag-profile',
      profileDir: path.join(os.tmpdir(), 'profile-two'),
      loggedIn: true,
      canPin: true,
    },
    {
      id: 'ag-win-three',
      label: 'Window Three',
      email: 'third.window@example.com',
      provider: 'antigravity',
      authMode: 'ag-profile',
      profileDir: path.join(os.tmpdir(), 'profile-three'),
      loggedIn: true,
      canPin: true,
    },
  ];

  const task = store.normalizeTask({
    title: 'Triple Window Build',
    project: projDir,
    agents: [
      { name: 'lead-core', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Core' },
      { name: 'ui-second', nickId: 'ag-win-two', model: 'claude-opus-5-5-high', mission: 'UI work' },
      { name: 'qa-third', nickId: 'ag-win-three', model: 'gemini-4-neon-high', mission: 'QA suite' },
    ],
  });

  const bothPrompts = prompt.buildSecondaryAgPrompt(task, 'models.json', catalog);
  assert.ok(bothPrompts);
  assert.ok(!bothPrompts.includes('@lead-core'));
  assert.match(bothPrompts, /=== CỬA SỔ ĐỘC LẬP \[second\.window@example\.com\] ===/);
  assert.match(bothPrompts, /=== CỬA SỔ ĐỘC LẬP \[third\.window@example\.com\] ===/);
  assert.match(bothPrompts, /Pre-flight Cửa sổ độc lập BẮT BUỘC.*second\.window@example\.com/);
  assert.match(bothPrompts, /Pre-flight Cửa sổ độc lập BẮT BUỘC.*third\.window@example\.com/);

  const onlySecond = prompt.buildSecondaryAgPrompt(task, 'models.json', catalog, 'ag-win-two');
  assert.ok(onlySecond);
  assert.ok(onlySecond.includes('@ui-second'));
  assert.ok(!onlySecond.includes('@qa-third'));
  assert.ok(!onlySecond.includes('third.window@example.com'));
  assert.match(onlySecond, /second\.window@example\.com/);
});

test('AGY_SELFTEST_DEMO_ACCOUNTS=1 returns clean @example.com demo accounts without BDDevLab or BYOM', async () => {
  const prev = process.env.AGY_SELFTEST_DEMO_ACCOUNTS;
  process.env.AGY_SELFTEST_DEMO_ACCOUNTS = '1';
  try {
    const catalog = await status.resolveNickCatalog([], { models: [] });
    const serialized = JSON.stringify(catalog);
    assert.doesNotMatch(serialized, /bddevlab|bdvdevlab|byom|chatgpt1/i);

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
    assert.strictEqual(alpha.cockpitReady, true);
    assert.strictEqual(beta.id, `ag-ck-${sha16('demo-ag-beta')}`);
    assert.strictEqual(beta.isReady, true);
    assert.strictEqual(beta.cockpitReady, true);
    assert.strictEqual(free.readyState, 'needs_verification');
    assert.strictEqual(free.isReady, false);
    assert.strictEqual(free.cockpitReady, false);
    assert.strictEqual(codex.provider, 'gpt');
    assert.strictEqual(codex.isReady, true);
    assert.strictEqual(codex.cockpitReady, true);
  } finally {
    if (prev === undefined) delete process.env.AGY_SELFTEST_DEMO_ACCOUNTS;
    else process.env.AGY_SELFTEST_DEMO_ACCOUNTS = prev;
  }
});

function sendUnmaskedServerFrame(socket, obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

function createMockCockpitWsServer(expectedToken) {
  const receivedFrames = [];
  let currentId = 'ws-acc-ultra';

  const srv = http.createServer((_req, res) => {
    res.writeHead(426);
    res.end();
  });

  srv.on('upgrade', (req, socket) => {
    if (req.headers.authorization !== `Bearer ${expectedToken}`) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n')
    );

    sendUnmaskedServerFrame(socket, { type: 'event.ready', payload: { version: '1.5.7' } });

    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const isMasked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        }
        let mask = null;
        if (isMasked) {
          if (buf.length < offset + 4) return;
          mask = buf.subarray(offset, offset + 4);
          offset += 4;
        }
        if (buf.length < offset + len) return;
        let data = buf.subarray(offset, offset + len);
        buf = buf.subarray(offset + len);
        if (opcode === 0x08) {
          socket.end();
          return;
        }
        if (isMasked && mask) {
          const out = Buffer.from(data);
          for (let i = 0; i < out.length; i++) out[i] ^= mask[i & 3];
          data = out;
        }
        if (opcode === 0x01) {
          const msg = JSON.parse(data.toString('utf8'));
          receivedFrames.push(msg);
          if (msg.type === 'request.get_accounts') {
            sendUnmaskedServerFrame(socket, {
              type: 'response.accounts',
              payload: {
                request_id: msg.payload.request_id,
                current_account_id: currentId,
                auth_token: expectedToken, // server echo canary -> client MUST strip!
                accounts: [
                  {
                    id: 'ws-acc-ultra',
                    email: 'ultra.live@example.com',
                    name: 'Ultra Live',
                    is_current: currentId === 'ws-acc-ultra',
                    disabled: false,
                    last_used: 1796410000,
                    subscription_tier: 'g1-ultra-tier',
                    refresh_token: 'CANARY_WS_REFRESH_SECRET',
                  },
                  {
                    id: 'ws-acc-pro',
                    email: 'pro.live@example.com',
                    name: 'Pro Live',
                    is_current: currentId === 'ws-acc-pro',
                    disabled: false,
                    last_used: 1796400000,
                    subscription_tier: 'g1-pro-tier',
                  },
                  {
                    id: 'ws-acc-free',
                    email: 'free.live@example.com',
                    name: 'Free Live',
                    is_current: false,
                    disabled: false,
                    last_used: 1796390000,
                    subscription_tier: 'free-tier',
                  },
                  {
                    id: 'ws-acc-disabled',
                    email: 'disabled.live@example.com',
                    name: 'Disabled Live',
                    is_current: false,
                    disabled: true,
                    last_used: 1796380000,
                    subscription_tier: 'g1-pro-tier',
                  },
                ],
              },
            });
          } else if (msg.type === 'request.switch_account') {
            if (msg.payload.account_id === 'fail-switch-id') {
              sendUnmaskedServerFrame(socket, {
                type: 'event.switch_error',
                payload: { request_id: msg.payload.request_id, error: 'Account locked' },
              });
            } else {
              currentId = msg.payload.account_id;
              sendUnmaskedServerFrame(socket, {
                type: 'event.account_switched',
                payload: { account_id: currentId, current_account_id: currentId },
              });
            }
          }
        }
      }
    });
  });

  return {
    srv,
    receivedFrames,
    listen: () => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port))),
    close: () => new Promise((r) => srv.close(() => r())),
  };
}

test('cockpit.js: MSIX exe discovery, WebSocket handshake/switch, auto-launch, SQLite fallback, and atomic Codex auth switch', async () => {
  // 1) Discover cockpit-tools.exe inside %LOCALAPPDATA%\Packages\OpenAI.Codex_*\LocalCache\Local\Cockpit Tools
  const fakeLocalAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-localappdata-'));
  const msixDir = path.join(fakeLocalAppData, 'Packages', 'OpenAI.Codex_2p2nqsd0c76g0', 'LocalCache', 'Local', 'Cockpit Tools');
  fs.mkdirSync(msixDir, { recursive: true });
  const fakeExe = path.join(msixDir, 'cockpit-tools.exe');
  fs.writeFileSync(fakeExe, 'MZ-mock', 'utf8');

  const discoveredExe = cockpit.resolveCockpitToolsExe({
    localAppData: fakeLocalAppData,
    programFiles: path.join(fakeLocalAppData, 'NoProgramFiles'),
    programFilesX86: '',
  });
  assert.strictEqual(discoveredExe, fakeExe);

  // 2) Live WebSocket mock server + secret stripping
  const secretAuthToken = 'CANARY_WS_AUTH_SECRET_889900';
  const mockWs = createMockCockpitWsServer(secretAuthToken);
  const wsPort = await mockWs.listen();
  const ckDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-ws-test-'));

  try {
    // Initially no server.json -> test auto-launch on switchCockpitAccount via spawnFn!
    let spawnedExe = null;
    const switchedFromCold = await cockpit.switchCockpitAccount('ws-acc-pro', {
      cockpitDir: ckDir,
      localAppData: fakeLocalAppData,
      programFiles: path.join(fakeLocalAppData, 'NoProgramFiles'),
      startupTimeoutMs: 1500,
      spawnFn: (exePath) => {
        spawnedExe = exePath;
        setTimeout(() => {
          fs.writeFileSync(
            path.join(ckDir, 'server.json'),
            JSON.stringify({ ws_port: wsPort, pid: process.pid, auth_token: secretAuthToken, version: '1.5.7' }),
            'utf8'
          );
        }, 60);
        return { unref() {} };
      },
    });
    assert.strictEqual(spawnedExe, fakeExe);
    assert.strictEqual(switchedFromCold.ok, true);
    assert.strictEqual(switchedFromCold.currentAccountId, 'ws-acc-pro');

    // readServerConfig must never leak auth_token
    const pubCfg = cockpit.readServerConfig(ckDir);
    assert.strictEqual(pubCfg.ok, true);
    assert.strictEqual(pubCfg.wsPort, wsPort);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(pubCfg, 'auth_token'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(pubCfg, 'authToken'), false);
    assert.ok(!JSON.stringify(pubCfg).includes(secretAuthToken));

    // Verify exact hello + request.get_accounts frames and token stripping
    const liveRes = await cockpit.getLiveCockpitAccounts({ cockpitDir: ckDir });
    assert.strictEqual(liveRes.ok, true);
    assert.strictEqual(liveRes.source, 'ws');
    assert.strictEqual(liveRes.currentAccountId, 'ws-acc-pro');
    assert.strictEqual(liveRes.accounts.length, 4);
    assert.ok(!JSON.stringify(liveRes).includes(secretAuthToken));
    assert.ok(!JSON.stringify(liveRes).includes('CANARY_WS_REFRESH_SECRET'));
    assert.ok(mockWs.receivedFrames.some((f) => f.type === 'hello' && f.payload.client === 'vscode-extension' && f.payload.protocol === 1));

    // Switch failure event rejects cleanly
    await assert.rejects(
      () => cockpit.switchCockpitAccount('fail-switch-id', { cockpitDir: ckDir }),
      /Account locked/
    );
  } finally {
    await mockWs.close();
  }

  // 3) When WS server is down / dead PID, getLiveCockpitAccounts falls back seamlessly to SQLite
  const sqliteDir = createCockpitFixture();
  fs.writeFileSync(
    path.join(sqliteDir, 'server.json'),
    JSON.stringify({ ws_port: 1, pid: 99999999, auth_token: 'dead-tok' }),
    'utf8'
  );
  const fallbackRes = await cockpit.getLiveCockpitAccounts({ cockpitDir: sqliteDir });
  assert.strictEqual(fallbackRes.ok, true);
  assert.strictEqual(fallbackRes.source, 'sqlite');
  assert.strictEqual(fallbackRes.accounts.length, 3);

  // 4) switchCodexAuthFromProfile backs up ~/.codex/auth.json.bak and writes atomically without leaking tokens
  const srcProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-src-prof-'));
  const targetCodexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-target-home-'));
  fs.writeFileSync(path.join(targetCodexHome, 'auth.json'), JSON.stringify({ email: 'old.codex@example.com' }), 'utf8');
  const jwtClaims = Buffer.from(
    JSON.stringify({
      email: 'new.pro@example.com',
      'https://api.openai.com/auth': { chatgpt_plan_type: 'pro' },
    }),
    'utf8'
  ).toString('base64url');
  fs.writeFileSync(
    path.join(srcProfile, 'auth.json'),
    JSON.stringify({ tokens: { id_token: `hdr.${jwtClaims}.sig`, access_token: 'CANARY_CODEX_ACCESS_SECRET' } }),
    'utf8'
  );

  const swCx = cockpit.switchCodexAuthFromProfile(srcProfile, targetCodexHome);
  assert.strictEqual(swCx.ok, true);
  assert.strictEqual(swCx.backedUp, true);
  assert.strictEqual(swCx.email, 'new.pro@example.com');
  assert.strictEqual(swCx.planTier, 'pro');
  assert.ok(!JSON.stringify(swCx).includes('CANARY_CODEX_ACCESS_SECRET'));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(targetCodexHome, 'auth.json.bak'), 'utf8')).email, 'old.codex@example.com');
  assert.strictEqual(status.readCodexAuthEmail(targetCodexHome), 'new.pro@example.com');
});

test('tier-accurate model filtering (ULTRA / PRO / PLUS / FREE) and strict short_remaining=0 exhausted guard', async () => {
  const ckDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-tiers-'));
  const tNow = 1796420000000;
  const reset5h = 1796438000000;
  const resetWeek = 1796900000000;

  // Build SQLite with Antigravity ULTRA, PRO, verified FREE, unverified FREE + Codex PRO (ready) & Codex PLUS (short_remaining = 0!)
  const agDb = new DatabaseSync(path.join(ckDir, 'antigravity_accounts.sqlite'));
  agDb.exec(`
    CREATE TABLE summaries (
      source INTEGER NOT NULL, position INTEGER NOT NULL, account_id TEXT NOT NULL,
      email TEXT NOT NULL, name TEXT, created_at INTEGER NOT NULL, last_used INTEGER NOT NULL,
      plan_type TEXT, subscription_active_until TEXT, PRIMARY KEY(source, position)
    );
    CREATE TABLE account_index_state (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), state TEXT NOT NULL);
  `);
  const insAg = agDb.prepare('INSERT INTO summaries VALUES (1, ?, ?, ?, ?, 1796300000, 1796400000, ?, NULL)');
  insAg.run(0, 'ag-ultra', 'ultra@example.com', 'Ultra', null);
  insAg.run(1, 'ag-pro', 'pro@example.com', 'Pro', null);
  insAg.run(2, 'ag-free-verified', 'free.ok@example.com', 'Free Verified', null);
  insAg.run(3, 'ag-free-unverified', 'free.unv@example.com', 'Free Unverified', null);
  agDb.prepare('INSERT INTO account_index_state VALUES (1, ?)').run(JSON.stringify({ current_id: 'ag-ultra' }));
  agDb.close();

  const qDb = new DatabaseSync(path.join(ckDir, 'platform-quota-history-v1.sqlite'));
  qDb.exec(`
    CREATE TABLE quota_observations (
      platform TEXT NOT NULL, account_id TEXT NOT NULL, account_created_at INTEGER NOT NULL,
      metric TEXT NOT NULL, label TEXT NOT NULL, observed_at INTEGER NOT NULL, remaining INTEGER NOT NULL, reset_at INTEGER,
      PRIMARY KEY(platform, account_id, account_created_at, metric, observed_at)
    ) WITHOUT ROWID;
  `);
  const insQ = qDb.prepare('INSERT INTO quota_observations VALUES (\'antigravity\', ?, 1796300000, ?, ?, ?, ?, ?)');
  // ULTRA with 3p-weekly = 0% and Gemini = 60%
  insQ.run('ag-ultra', 'gemini-5h', '5h', tNow, 60, reset5h);
  insQ.run('ag-ultra', 'gemini-weekly', 'wk', tNow, 70, resetWeek);
  insQ.run('ag-ultra', '3p-5h', '5h', tNow, 100, reset5h);
  insQ.run('ag-ultra', '3p-weekly', 'wk', tNow, 0, resetWeek);
  insQ.run('ag-ultra', 'gemini-4-carbon-(high)', 'Gemini 4 Carbon (High)', tNow, 60, reset5h);
  insQ.run('ag-ultra', 'claude-opus-5.5-(high)', 'Claude Opus 5.5 (High)', tNow, 100, reset5h);

  // PRO with Gemini = 80%, Claude = 50% (no Opus / xhigh quota)
  insQ.run('ag-pro', 'gemini-5h', '5h', tNow, 80, reset5h);
  insQ.run('ag-pro', 'gemini-weekly', 'wk', tNow, 85, resetWeek);
  insQ.run('ag-pro', '3p-5h', '5h', tNow, 50, reset5h);
  insQ.run('ag-pro', '3p-weekly', 'wk', tNow, 40, resetWeek);

  // FREE verified (has gemini-5h + Free models in modelQuotas)
  insQ.run('ag-free-verified', 'gemini-5h', '5h', tNow, 90, reset5h);
  insQ.run('ag-free-verified', 'gemini-3-flash', 'Gemini 3 Flash', tNow, 90, reset5h);
  insQ.run('ag-free-verified', 'gemini-4-hydrogen-low', 'Gemini 4 Hydrogen (Low)', tNow, 90, reset5h);

  // FREE unverified: has model metrics ONLY, NO gemini-5h/gemini-weekly bucket -> must stay needs_verification!
  insQ.run('ag-free-unverified', 'gemini-3-flash', 'Gemini 3 Flash', tNow, 100, reset5h);
  qDb.close();

  // Codex: 1 PLUS account with short_remaining=0 & weekly_remaining=20 (MUST BE EXHAUSTED!), 1 TEAM account (maps to PRO models!)
  const cxDb = new DatabaseSync(path.join(ckDir, 'codex_accounts.sqlite'));
  cxDb.exec(`
    CREATE TABLE summaries (
      source INTEGER NOT NULL, position INTEGER NOT NULL, account_id TEXT NOT NULL,
      email TEXT NOT NULL, name TEXT, created_at INTEGER NOT NULL, last_used INTEGER NOT NULL,
      plan_type TEXT, subscription_active_until TEXT, PRIMARY KEY(source, position)
    );
    CREATE TABLE account_index_state (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), state TEXT NOT NULL);
  `);
  const insCxS = cxDb.prepare('INSERT INTO summaries VALUES (1, ?, ?, ?, ?, 1796300000, 1796400000, ?, NULL)');
  insCxS.run(0, 'cx-zero', 'zero.plus@example.com', 'Zero Plus', 'plus');
  insCxS.run(1, 'cx-team', 'active.team@example.com', 'Active Team', 'team');
  cxDb.prepare('INSERT INTO account_index_state VALUES (1, ?)').run(JSON.stringify({ current_id: 'cx-zero' }));
  cxDb.close();

  const cxQ = new DatabaseSync(path.join(ckDir, 'codex-quota-history-v1.sqlite'));
  cxQ.exec(`
    CREATE TABLE quota_samples (
      account_id TEXT NOT NULL, identity TEXT NOT NULL, minute INTEGER NOT NULL,
      observed_at INTEGER NOT NULL, short_remaining INTEGER, weekly_remaining INTEGER,
      PRIMARY KEY(account_id, identity, minute)
    );
  `);
  const insCxQ = cxQ.prepare('INSERT INTO quota_samples VALUES (?, \'id\', 1, ?, ?, ?)');
  insCxQ.run('cx-zero', tNow, 0, 20);
  insCxQ.run('cx-team', tNow, 75, 88);
  cxQ.close();

  const catalog = await status.resolveNickCatalog([], null, {
    cockpitDir: ckDir,
    agDefaultLoggedIn: true,
    codexDefaultLoggedIn: true,
    liveAccounts: {
      ok: true,
      source: 'ws',
      currentAccountId: 'ag-ultra',
      accounts: [
        { id: 'ag-ultra', email: 'ultra@example.com', name: 'Ultra', is_current: true, disabled: false, subscription_tier: 'g1-ultra-tier' },
        { id: 'ag-pro', email: 'pro@example.com', name: 'Pro', is_current: false, disabled: false, subscription_tier: 'g1-pro-tier' },
        { id: 'ag-free-verified', email: 'free.ok@example.com', name: 'Free Verified', is_current: false, disabled: false, subscription_tier: 'free-tier' },
        { id: 'ag-free-unverified', email: 'free.unv@example.com', name: 'Free Unverified', is_current: false, disabled: false, subscription_tier: 'free-tier' },
      ],
    },
  });

  // 1) ULTRA: full model suite including xhigh, Opus 5.5, Orchestrator; Claude weekly=0% excluded from availableModels while Gemini=60% stays!
  const ultraNick = catalog.find((n) => n.email === 'ultra@example.com');
  assert.strictEqual(ultraNick.planTier, 'ULTRA');
  assert.ok(ultraNick.models.some((m) => m.id === 'gemini-4-neon-xhigh'));
  assert.ok(ultraNick.models.some((m) => m.id === 'gemini-pro-orchestrator'));
  assert.ok(ultraNick.models.some((m) => m.id === 'claude-opus-5-5-high' && m.weeklyPercent === 0));
  assert.ok(!ultraNick.availableModels.some((m) => /claude/i.test(m.id)));
  assert.ok(ultraNick.availableModels.some((m) => m.id === 'gemini-4-carbon-high' && m.quotaPercent === 60));

  // 2) PRO: Hydrogen/Carbon + Sonnet 5.5; hides xhigh, Opus, Neon, Orchestrator
  const proNick = catalog.find((n) => n.email === 'pro@example.com');
  assert.strictEqual(proNick.planTier, 'PRO');
  assert.ok(proNick.availableModels.some((m) => m.id === 'gemini-4-carbon-high'));
  assert.ok(proNick.availableModels.some((m) => m.id === 'claude-sonnet-5-5-high'));
  assert.ok(!proNick.models.some((m) => /-xhigh|claude-opus|gemini-4-neon|orchestrator/i.test(m.id)));

  // 3) FREE (verified): ONLY Free models from modelQuotas; ZERO claude, neon, carbon, orchestrator
  const freeOk = catalog.find((n) => n.email === 'free.ok@example.com');
  assert.strictEqual(freeOk.planTier, 'FREE');
  assert.strictEqual(freeOk.readyState, 'ready');
  assert.deepStrictEqual(
    freeOk.models.map((m) => m.id),
    ['gemini-3-flash', 'gemini-4-hydrogen-low']
  );
  assert.ok(!freeOk.models.some((m) => /claude|neon|carbon|orchestrator/i.test(m.id)));

  // 4) FREE (unverified without gemini-5h/weekly): stays needs_verification with models=[]
  const freeUnv = catalog.find((n) => n.email === 'free.unv@example.com');
  assert.strictEqual(freeUnv.planTier, 'FREE');
  assert.strictEqual(freeUnv.readyState, 'needs_verification');
  assert.deepStrictEqual(freeUnv.models, []);
  assert.deepStrictEqual(freeUnv.availableModels, []);

  // 5) Codex PLUS with short_remaining=0 & weekly_remaining=20 -> MUST be exhausted!
  const cxZero = catalog.find((n) => n.email === 'zero.plus@example.com');
  assert.strictEqual(cxZero.provider, 'gpt');
  assert.strictEqual(cxZero.planTier, 'PLUS');
  assert.strictEqual(cxZero.readyState, 'exhausted');
  assert.strictEqual(cxZero.isReady, false);
  assert.strictEqual(cxZero.readyQuotaPct, 0);
  assert.deepStrictEqual(cxZero.availableModels, []);
  assert.strictEqual(cxZero.models[0].quotaRemaining, '0%');
  assert.strictEqual(cxZero.models[0].weeklyRemaining, '20%');

  // 6) Codex TEAM -> normalized to PRO tier with exact 6 PRO models
  const cxTeam = catalog.find((n) => n.email === 'active.team@example.com');
  assert.strictEqual(cxTeam.provider, 'gpt');
  assert.strictEqual(cxTeam.planTier, 'PRO');
  assert.deepStrictEqual(
    cxTeam.models.map((m) => m.id),
    ['gpt-5.4', 'gpt-5.4-pro', 'gpt-5.3-codex', 'gpt-5.2-codex', 'o3-pro', 'codex-mini-latest']
  );
});

test('current_account.json / account_index_state / WS current_account_id deterministically sync isCurrent and readyQuotaPct (0..100)', async () => {
  const ckDir = createCockpitFixture({ agCurrentId: 'acc-alpha-0001' });

  // 1) Write current_account.json pointing to Beta (`acc-beta-0002`) -> overrides SQLite account_index_state (`acc-alpha-0001`) when WS is down
  fs.writeFileSync(
    path.join(ckDir, 'current_account.json'),
    JSON.stringify({
      current_account_id: 'acc-beta-0002',
      email: 'beta.ultra@example.com',
      access_token: 'CANARY_CUR_JSON_TOKEN_DO_NOT_LEAK',
    }),
    'utf8'
  );

  const sqliteLive = await cockpit.getLiveCockpitAccounts({ cockpitDir: ckDir });
  assert.strictEqual(sqliteLive.ok, true);
  assert.strictEqual(sqliteLive.source, 'sqlite');
  assert.strictEqual(sqliteLive.currentAccountId, 'acc-beta-0002');
  assert.strictEqual(sqliteLive.accounts.find((a) => a.id === 'acc-beta-0002').is_current, true);
  assert.strictEqual(sqliteLive.accounts.find((a) => a.id === 'acc-alpha-0001').is_current, false);
  assert.ok(!JSON.stringify(sqliteLive).includes('CANARY_CUR_JSON_TOKEN_DO_NOT_LEAK'));

  const overviewFromCurJson = status.readCockpitOverview({ cockpitDir: ckDir });
  assert.strictEqual(overviewFromCurJson.antigravity.currentId, 'acc-beta-0002');
  assert.strictEqual(overviewFromCurJson.antigravity.accounts.find((a) => a.accountId === 'acc-beta-0002').isCurrent, true);
  assert.strictEqual(overviewFromCurJson.antigravity.accounts.find((a) => a.accountId === 'acc-beta-0002').readyQuotaPct, 95);
  assert.strictEqual(overviewFromCurJson.antigravity.accounts.find((a) => a.accountId === 'acc-alpha-0001').isCurrent, false);
  assert.strictEqual(overviewFromCurJson.antigravity.accounts.find((a) => a.accountId === 'acc-alpha-0001').readyQuotaPct, 84);

  const catalogFromCurJson = await status.resolveNickCatalog([], null, {
    cockpitDir: ckDir,
    agDefaultLoggedIn: true,
    liveAccounts: sqliteLive,
  });
  const agDefBeta = catalogFromCurJson.find((n) => n.id === 'ag-default');
  assert.strictEqual(agDefBeta.email, 'beta.ultra@example.com');
  assert.strictEqual(agDefBeta.isCurrent, true);
  assert.strictEqual(agDefBeta.readyQuotaPct, 95);

  // 2) Live WS `current_account_id` overrides stale `is_current` item flags AND `current_account.json`
  const catalogFromWs = await status.resolveNickCatalog([], null, {
    cockpitDir: ckDir,
    agDefaultLoggedIn: true,
    liveAccounts: {
      ok: true,
      source: 'ws',
      currentAccountId: 'acc-alpha-0001',
      accounts: [
        { id: 'acc-alpha-0001', email: 'alpha.ultra@example.com', is_current: false, disabled: false, subscription_tier: 'g1-ultra-tier' },
        { id: 'acc-beta-0002', email: 'beta.ultra@example.com', is_current: true, disabled: false, subscription_tier: 'g1-ultra-tier' },
      ],
    },
  });
  const agDefAlpha = catalogFromWs.find((n) => n.id === 'ag-default');
  assert.strictEqual(agDefAlpha.email, 'alpha.ultra@example.com');
  assert.strictEqual(agDefAlpha.isCurrent, true);
  assert.strictEqual(agDefAlpha.readyQuotaPct, 84);
  for (const n of catalogFromWs) {
    assert.ok(Number.isInteger(n.readyQuotaPct) && n.readyQuotaPct >= 0 && n.readyQuotaPct <= 100);
  }

  // 3) Stale current_account.json pointing to deleted/disabled account when WS is down MUST fall through to valid SQLite account_index_state (`acc-alpha-0001`)!
  fs.writeFileSync(
    path.join(ckDir, 'current_account.json'),
    JSON.stringify({
      current_account_id: 'deleted-ghost-id-999',
      email: 'deleted.ghost@example.com',
    }),
    'utf8'
  );
  const sqliteFallbackValid = await cockpit.getLiveCockpitAccounts({ cockpitDir: ckDir });
  assert.strictEqual(sqliteFallbackValid.currentAccountId, 'acc-alpha-0001');
  assert.strictEqual(sqliteFallbackValid.accounts.find((a) => a.id === 'acc-alpha-0001').is_current, true);

  const catAfterDeletedCurJson = await status.resolveNickCatalog([], null, {
    cockpitDir: ckDir,
    agDefaultLoggedIn: true,
    liveAccounts: sqliteFallbackValid,
  });
  const agDefRecovered = catAfterDeletedCurJson.find((n) => n.id === 'ag-default');
  assert.strictEqual(agDefRecovered.source, 'cockpit');
  assert.strictEqual(agDefRecovered.email, 'alpha.ultra@example.com');
  assert.strictEqual(agDefRecovered.isCurrent, true);
  assert.strictEqual(agDefRecovered.readyQuotaPct, 84);

  // Also test when current_account.json points to a `disabled: true` account while SQLite current_id (`acc-alpha-0001`) is active
  fs.writeFileSync(
    path.join(ckDir, 'current_account.json'),
    JSON.stringify({
      current_account_id: 'acc-beta-0002',
      email: 'beta.ultra@example.com',
    }),
    'utf8'
  );
  const catWhenBetaDisabled = await status.resolveNickCatalog([], null, {
    cockpitDir: ckDir,
    agDefaultLoggedIn: true,
    liveAccounts: {
      ok: true,
      source: 'sqlite',
      currentAccountId: 'acc-alpha-0001',
      accounts: [
        { id: 'acc-alpha-0001', email: 'alpha.ultra@example.com', is_current: true, disabled: false, subscription_tier: 'g1-ultra-tier' },
        { id: 'acc-beta-0002', email: 'beta.ultra@example.com', is_current: false, disabled: true, subscription_tier: 'g1-ultra-tier' },
      ],
    },
  });
  assert.strictEqual(catWhenBetaDisabled.find((n) => n.id === 'ag-default').email, 'alpha.ultra@example.com');
  assert.strictEqual(catWhenBetaDisabled.find((n) => n.id === 'ag-default').source, 'cockpit');

  // 4) Weekly-only measured quota (`gemini-5h` null, `gemini-weekly` 85%) yields readyQuotaPct = 85 (clamped 0..100, never 0)
  const weeklyOnlyPct = status.computeReadyQuotaPct({
    readyState: 'ready',
    disabled: false,
    isReady: true,
    canSwitchAndPin: true,
    quotaGrid: [
      { key: 'gemini-5h', label: 'Gemini · 5h', pct: null, blockedByWeekly: false },
      { key: 'gemini-weekly', label: 'Gemini · Weekly', pct: 85, blockedByWeekly: false },
    ],
    availableModels: [],
    models: [],
  });
  assert.strictEqual(weeklyOnlyPct, 85);

  // 5) Live WS returning deleted/disabled `current_account_id` preserves valid item `is_current` and falls back to JSON -> SQLite!
  let wsResponsePayload = null;
  const fallbackWsToken = 'CANARY_WS_FALLBACK_TOK_7788';
  const customWsSrv = http.createServer((_req, res) => {
    res.writeHead(426);
    res.end();
  });
  customWsSrv.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n')
    );
    let recv = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      recv = Buffer.concat([recv, chunk]);
      while (recv.length >= 2) {
        const opcode = recv[0] & 0x0f;
        const masked = (recv[1] & 0x80) !== 0;
        let len = recv[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (recv.length < 4) return;
          len = recv.readUInt16BE(2);
          off = 4;
        }
        const mask = masked ? recv.subarray(off, off + 4) : null;
        if (masked) off += 4;
        if (recv.length < off + len) return;
        let payload = recv.subarray(off, off + len);
        recv = recv.subarray(off + len);
        if (opcode === 0x08) {
          socket.end();
          return;
        }
        if (masked && mask) {
          const out = Buffer.from(payload);
          for (let i = 0; i < out.length; i++) out[i] ^= mask[i & 3];
          payload = out;
        }
        if (opcode === 0x01) {
          const msg = JSON.parse(payload.toString('utf8'));
          if (msg.type === 'request.get_accounts') {
            sendUnmaskedServerFrame(socket, {
              type: 'response.accounts',
              payload: { request_id: msg.payload.request_id, ...wsResponsePayload },
            });
          }
        }
      }
    });
  });

  const fbPort = await new Promise((r) => customWsSrv.listen(0, '127.0.0.1', () => r(customWsSrv.address().port)));
  try {
    fs.writeFileSync(
      path.join(ckDir, 'server.json'),
      JSON.stringify({ ws_port: fbPort, pid: process.pid, auth_token: fallbackWsToken, version: '1.5.8' }),
      'utf8'
    );

    // 5a) WS `current_account_id` points to a deleted ID, while `acc-beta-0002` has valid `is_current: true` -> MUST NOT wipe `acc-beta-0002.is_current`!
    wsResponsePayload = {
      current_account_id: 'deleted-ws-id-404',
      accounts: [
        { id: 'acc-alpha-0001', email: 'alpha.ultra@example.com', is_current: false, disabled: false },
        { id: 'acc-beta-0002', email: 'beta.ultra@example.com', is_current: true, disabled: false },
      ],
    };
    const wsPreservedFlag = await cockpit.getLiveCockpitAccounts({ cockpitDir: ckDir });
    assert.strictEqual(wsPreservedFlag.source, 'ws');
    assert.strictEqual(wsPreservedFlag.currentAccountId, 'acc-beta-0002');
    assert.strictEqual(wsPreservedFlag.accounts.find((a) => a.id === 'acc-beta-0002').is_current, true);

    // 5b) WS `current_account_id` points to a `disabled: true` account & no item has `is_current: true` -> falls back to `current_account.json` (`acc-beta-0002`)!
    fs.writeFileSync(
      path.join(ckDir, 'current_account.json'),
      JSON.stringify({ current_account_id: 'acc-beta-0002', email: 'beta.ultra@example.com' }),
      'utf8'
    );
    wsResponsePayload = {
      current_account_id: 'acc-disabled-999',
      accounts: [
        { id: 'acc-alpha-0001', email: 'alpha.ultra@example.com', is_current: false, disabled: false },
        { id: 'acc-beta-0002', email: 'beta.ultra@example.com', is_current: false, disabled: false },
        { id: 'acc-disabled-999', email: 'dis@example.com', is_current: true, disabled: true },
      ],
    };
    const wsFellBackToJson = await cockpit.getLiveCockpitAccounts({ cockpitDir: ckDir });
    assert.strictEqual(wsFellBackToJson.source, 'ws');
    assert.strictEqual(wsFellBackToJson.currentAccountId, 'acc-beta-0002');
    assert.strictEqual(wsFellBackToJson.accounts.find((a) => a.id === 'acc-beta-0002').is_current, true);
    assert.strictEqual(wsFellBackToJson.accounts.find((a) => a.id === 'acc-disabled-999').is_current, false);

    // 5c) WS `current_account_id` is deleted AND `current_account.json` is deleted -> falls back to SQLite `account_index_state` (`acc-alpha-0001`)!
    fs.unlinkSync(path.join(ckDir, 'current_account.json'));
    wsResponsePayload = {
      current_account_id: 'deleted-ws-id-404',
      accounts: [
        { id: 'acc-alpha-0001', email: 'alpha.ultra@example.com', is_current: false, disabled: false },
        { id: 'acc-beta-0002', email: 'beta.ultra@example.com', is_current: false, disabled: false },
      ],
    };
    const wsFellBackToSqlite = await cockpit.getLiveCockpitAccounts({ cockpitDir: ckDir });
    assert.strictEqual(wsFellBackToSqlite.source, 'ws');
    assert.strictEqual(wsFellBackToSqlite.currentAccountId, 'acc-alpha-0001');
    assert.strictEqual(wsFellBackToSqlite.accounts.find((a) => a.id === 'acc-alpha-0001').is_current, true);
  } finally {
    await new Promise((r) => customWsSrv.close(() => r()));
  }
});
