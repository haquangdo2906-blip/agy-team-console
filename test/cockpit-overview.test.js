'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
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

  // Alpha: older observation superseded by tNew; Claude weekly = 0 & 3p-5h reset_at = null -> blockedByWeekly
  insObs.run('antigravity', 'acc-alpha-0001', 'gemini-5h', 'Five Hour Limit Remaining', tOld, 40, reset5h);
  insObs.run('antigravity', 'acc-alpha-0001', 'gemini-5h', 'Five Hour Limit Remaining', tNew, 84, reset5h);
  insObs.run('antigravity', 'acc-alpha-0001', 'gemini-weekly', 'Weekly Limit Remaining', tNew, 91, resetWeekly);
  insObs.run('antigravity', 'acc-alpha-0001', '3p-5h', 'Five Hour Limit Remaining', tNew, 100, null);
  insObs.run('antigravity', 'acc-alpha-0001', '3p-weekly', 'Weekly Limit Remaining', tNew, 0, resetWeekly);
  insObs.run('antigravity', 'acc-alpha-0001', 'gemini-4-hydrogen-high', 'Gemini 4 Hydrogen (High)', tNew, 84, reset5h);
  insObs.run('antigravity', 'acc-alpha-0001', 'claude-opus-5-5-high', 'Claude Opus 5.5 (High)', tNew, 100, null);

  // Colliding account_id on a DIFFERENT platform ('cursor' / 'other-platform') with newer timestamp MUST BE IGNORED!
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

test('Cockpit isolation: empty profile sets cockpitReady=true & canPin=false, wrong email blocks canPin, matching vscdb enables parallel pin', async () => {
  const cockpitDir = createCockpitFixture();
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ck-proj-'));
  const expectedBetaId = `ag-ck-${sha16('acc-beta-0002')}`;
  const expectedFreeId = `ag-ck-${sha16('acc-free-0003')}`;

  // Phase A: Beta's isolated profileDir is EMPTY (not yet opened/logged in)
  const catEmpty = await status.resolveNickCatalog([], { capturedAt: '2026-12-05T00:00:00Z', models: [] }, {
    cockpitDir,
    agDefaultLoggedIn: true,
    codexDefaultLoggedIn: true,
    byomAccounts: { ok: true, accounts: [] },
  });

  // Canary secrets in cockpitDir must never be read or leaked
  const dumped = JSON.stringify(catEmpty);
  assert.ok(!dumped.includes('CANARY_STORAGE_MASTER_SECRET_DO_NOT_READ'));
  assert.ok(!dumped.includes('CANARY_ENCRYPTED_REFRESH_SECRET_DO_NOT_READ'));

  // 1) Current Antigravity account merged into `ag-default` (and ignores 'cursor' platform collision!)
  const agCurrent = catEmpty.find((n) => n.id === 'ag-default');
  assert.ok(agCurrent);
  assert.strictEqual(agCurrent.email, 'alpha.ultra@example.com');
  assert.strictEqual(agCurrent.planTier, 'ULTRA');
  assert.strictEqual(agCurrent.isCurrent, true);
  assert.strictEqual(agCurrent.cockpitReady, true);
  assert.strictEqual(agCurrent.isReady, true);
  assert.strictEqual(agCurrent.quotaGrid[0].pct, 84, 'Must read antigravity platform=84, ignoring cursor platform=11');
  assert.strictEqual(agCurrent.quotaGrid[2].blockedByWeekly, true);
  assert.strictEqual(agCurrent.quotaGrid[2].note, 'Đã đạt giới hạn tuần');
  assert.strictEqual(agCurrent.totalQuotaScore, 175);

  // 2) Beta has deterministic sha256 ID; with empty profileDir: cockpitReady=true, quotaGrid & score preserved, but loggedIn=false & canPin=false!
  const betaEmpty = catEmpty.find((n) => n.id === expectedBetaId);
  assert.ok(betaEmpty, `Expected deterministic ID ${expectedBetaId}`);
  assert.strictEqual(betaEmpty.email, 'beta.ultra@example.com');
  assert.strictEqual(betaEmpty.readyState, 'ready');
  assert.strictEqual(betaEmpty.cockpitReady, true);
  assert.strictEqual(betaEmpty.loggedIn, false);
  assert.strictEqual(betaEmpty.canPin, false);
  assert.strictEqual(betaEmpty.isReady, false);
  assert.strictEqual(betaEmpty.quotaGrid[2].pct, 95);
  assert.strictEqual(betaEmpty.totalQuotaScore, 265); // 72 + 86 + 95 + 12 preserved even when profile empty!
  assert.match(betaEmpty.pinReason, /Sẵn sàng trong Cockpit/i);

  // Dispatching to empty Beta profile MUST be rejected by validateTask
  const tryEmptyBeta = store.normalizeTask({
    title: 'Dispatch into unlogged isolated profile',
    project: projDir,
    agents: [{ name: 'w-beta', nickId: expectedBetaId, model: 'claude-opus-5-5-high', mission: 'Should be blocked' }],
  });
  assert.strictEqual(store.validateTask(tryEmptyBeta, null, catEmpty).ok, false);

  // 3) Free account stays needs_verification (ignoring 'cursor' platform collision)
  const agFree = catEmpty.find((n) => n.id === expectedFreeId);
  assert.ok(agFree);
  assert.strictEqual(agFree.readyState, 'needs_verification');
  assert.strictEqual(agFree.cockpitReady, false);
  assert.strictEqual(agFree.isReady, false);
  assert.strictEqual(agFree.canPin, false);
  assert.strictEqual(agFree.totalQuotaScore, -1);

  // Phase B: Beta's isolated profileDir has a state.vscdb signed into the WRONG email!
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
    byomAccounts: { ok: true, accounts: [] },
  });
  const betaWrong = catWrongEmail.find((n) => n.id === expectedBetaId);
  assert.strictEqual(betaWrong.loggedIn, true);
  assert.strictEqual(betaWrong.canPin, false);
  assert.strictEqual(betaWrong.isReady, false);
  assert.match(betaWrong.pinReason, /email khác \(wrong\.person@example\.com\)/i);

  const wrongEmailValidation = store.validateTask(tryEmptyBeta, null, catWrongEmail);
  assert.strictEqual(wrongEmailValidation.ok, false);
  assert.match(wrongEmailValidation.errors.join('\n'), /wrong\.person@example\.com/);

  // Phase C: Beta's isolated profileDir is signed into the MATCHING email (`beta.ultra@example.com`)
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
    byomAccounts: { ok: true, accounts: [] },
  });
  const betaReady = catReady.find((n) => n.id === expectedBetaId);
  assert.strictEqual(betaReady.loggedIn, true);
  assert.strictEqual(betaReady.canPin, true);
  assert.strictEqual(betaReady.isReady, true);
  assert.strictEqual(betaReady.cockpitReady, true);
  assert.ok(betaReady.availableModels.some((m) => m.id === 'claude-opus-5-5-high'));

  const cxMain = catReady.find((n) => n.id === 'codex-default');
  assert.strictEqual(cxMain.email, 'codex.team@example.com');
  assert.strictEqual(cxMain.planTier, 'PLUS');
  assert.strictEqual(cxMain.isReady, true);

  const validMultiEmailTask = store.normalizeTask({
    title: 'Verified Multi Gmail Routing',
    project: projDir,
    agents: [
      { name: 'alpha-gem', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Backend API' },
      { name: 'beta-claude', nickId: expectedBetaId, model: 'claude-opus-5-5-high', mission: 'UI Architecture' },
      { name: 'cx-worker', nickId: 'codex-default', model: cxMain.availableModels[0].id, mission: 'Test harness' },
    ],
  });
  const okRes = store.validateTask(validMultiEmailTask, null, catReady);
  assert.strictEqual(okRes.ok, true, okRes.errors.join('; '));

  const promptText = prompt.buildTaskPrompt(validMultiEmailTask, 'models.json', catReady);
  assert.match(promptText, /\[Nick: Antigravity #1 \(Chính\) <alpha\.ultra@example\.com>/);
  assert.match(promptText, new RegExp(`\\[Nick: beta\\.ultra@example\\.com \\(\`${expectedBetaId}\``));
  assert.match(promptText, /"email":\s*"alpha\.ultra@example\.com"/);
  assert.match(promptText, /"email":\s*"beta\.ultra@example\.com"/);
  assert.match(promptText, /"email":\s*"codex\.team@example\.com"/);

  // Saved ag-profile nick with matching email also enforces isolated profileDir sign-in & deduplicates card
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
    byomAccounts: { ok: true, accounts: [] },
  });
  assert.strictEqual(catSavedUnlogged.filter((n) => n.email === 'beta.ultra@example.com').length, 1);
  const mergedUnlogged = catSavedUnlogged.find((n) => n.id === 'saved-beta-win');
  assert.strictEqual(mergedUnlogged.cockpitReady, true);
  assert.strictEqual(mergedUnlogged.loggedIn, false);
  assert.strictEqual(mergedUnlogged.canPin, false);
});

test('default session identity guard: ag-default and codex-default never merge mismatched email or stale current_id', async () => {
  // 1) Local primary state.vscdb is signed into `local.primary@example.com`, while Cockpit current_id is `acc-alpha-0001` (`alpha.ultra@example.com`)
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
    byomAccounts: { ok: true, accounts: [] },
  });

  const agDefault = catalog.find((n) => n.id === 'ag-default');
  assert.strictEqual(agDefault.email, 'local.primary@example.com');
  assert.strictEqual(agDefault.planTier, 'PRO');
  assert.strictEqual(agDefault.source, 'local');

  // Cockpit's `alpha.ultra@example.com` was NOT lost — it was emitted as its own `ag-ck-*` card!
  const alphaCk = catalog.find((n) => n.id === `ag-ck-${sha16('acc-alpha-0001')}`);
  assert.ok(alphaCk, 'Unmatched Cockpit current_id account must be emitted as ag-ck-<hash16>');
  assert.strictEqual(alphaCk.email, 'alpha.ultra@example.com');
  assert.strictEqual(alphaCk.cockpitReady, true);

  // Codex default kept `local.codex@example.com`, and Cockpit's `codex.team@example.com` was emitted as `cx-ck-*`!
  const cxDefault = catalog.find((n) => n.id === 'codex-default');
  assert.strictEqual(cxDefault.email, 'local.codex@example.com');
  assert.strictEqual(cxDefault.source, 'local');
  const cxCk = catalog.find((n) => n.id === `cx-ck-${sha16('cx-plus-0001')}`);
  assert.ok(cxCk, 'Unmatched Cockpit Codex account must be emitted as cx-ck-<hash16>');
  assert.strictEqual(cxCk.email, 'codex.team@example.com');
  assert.strictEqual(cxCk.cockpitReady, true);
  assert.strictEqual(cxCk.canPin, false, 'Empty CODEX_HOME for cx-ck-* must not be pinnable yet');

  // 2) Stale/mismatched current_id without localMeta must NEVER fall back to rows[0]
  const staleDir = createCockpitFixture({ agCurrentId: 'missing-stale-id', cxCurrentId: 'missing-cx-id' });
  const staleCatalog = await status.resolveNickCatalog([], { models: [] }, {
    cockpitDir: staleDir,
    agDefaultLoggedIn: true,
    codexDefaultLoggedIn: true,
    byomAccounts: { ok: true, accounts: [] },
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
    byomAccounts: { ok: true, accounts: [] },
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

  // Combined output must clearly separate the 2 distinct secondary windows with pre-flight account guards
  const bothPrompts = prompt.buildSecondaryAgPrompt(task, 'models.json', catalog);
  assert.ok(bothPrompts);
  assert.ok(!bothPrompts.includes('@lead-core'));
  assert.match(bothPrompts, /=== CỬA SỔ ĐỘC LẬP \[second\.window@example\.com\] ===/);
  assert.match(bothPrompts, /=== CỬA SỔ ĐỘC LẬP \[third\.window@example\.com\] ===/);
  assert.match(bothPrompts, /Pre-flight Cửa sổ độc lập BẮT BUỘC.*second\.window@example\.com/);
  assert.match(bothPrompts, /Pre-flight Cửa sổ độc lập BẮT BUỘC.*third\.window@example\.com/);

  // Targeting a single secondary nickId emits ONLY that window's agent & account
  const onlySecond = prompt.buildSecondaryAgPrompt(task, 'models.json', catalog, 'ag-win-two');
  assert.ok(onlySecond);
  assert.ok(onlySecond.includes('@ui-second'));
  assert.ok(!onlySecond.includes('@qa-third'));
  assert.ok(!onlySecond.includes('third.window@example.com'));
  assert.match(onlySecond, /second\.window@example\.com/);
});

test('AGY_SELFTEST_DEMO_ACCOUNTS=1 returns clean @example.com demo accounts with demoProfileSignedIn enabled', async () => {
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
    assert.strictEqual(alpha.cockpitReady, true);
    assert.strictEqual(beta.id, `ag-ck-${sha16('demo-ag-beta')}`);
    assert.strictEqual(beta.isReady, true);
    assert.strictEqual(beta.cockpitReady, true);
    assert.strictEqual(free.readyState, 'needs_verification');
    assert.strictEqual(free.isReady, false);
    assert.strictEqual(free.cockpitReady, false);
    assert.strictEqual(codex.isReady, true);
    assert.strictEqual(codex.cockpitReady, true);
  } finally {
    if (prev === undefined) delete process.env.AGY_SELFTEST_DEMO_ACCOUNTS;
    else process.env.AGY_SELFTEST_DEMO_ACCOUNTS = prev;
  }
});
