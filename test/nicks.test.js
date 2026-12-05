'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.env.AGY_TEAM_DATA) {
  process.env.AGY_TEAM_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-team-nicks-test-'));
}

const store = require('../src/lib/store');
const status = require('../src/lib/status');
const prompt = require('../src/lib/prompt');

test('sanitizeNicksList & sanitizeModelsList purge BDDevLab, BYOM, chatgpt1, gpt-5812f5 and unify provider=gpt', () => {
  // 1. Write dirty legacy models.json directly to disk and verify loadModels() cleans it automatically
  store.writeJson(store.FILES.models, {
    capturedAt: '2026-12-05T00:00:00Z',
    models: [
      { id: 'byom/gpt-6.2-sol-high', displayName: 'GPT-6.2-Sol (High)', quotaRemaining: null },
      { id: 'bddevlab-model-1', displayName: 'BDDevLab Special', quotaRemaining: '100%' },
      { id: 'custom-1', displayName: 'BDVDevLab Gateway Route', quotaRemaining: '100%' },
      { id: 'gemini-4-carbon-high', displayName: 'Gemini 4 Carbon (High)', quotaRemaining: '88%' },
      { id: 'gpt-5.3-codex', displayName: 'GPT-5.3 Codex', quotaRemaining: '65%' },
      { id: 'o3-pro', displayName: 'o3-pro', quotaRemaining: '65%' },
    ],
  });

  const loadedModels = store.loadModels();
  assert.deepStrictEqual(
    loadedModels.models.map((m) => m.id),
    ['gemini-4-carbon-high', 'gpt-5.3-codex', 'o3-pro']
  );
  assert.strictEqual(loadedModels.models[1].provider, 'gpt');
  assert.strictEqual(loadedModels.models[2].provider, 'gpt');

  // 2. Write dirty legacy nicks.json directly to disk and verify loadNicks() purges all forbidden entries & normalizes codex/chatgpt/openai -> gpt
  const validCodexDir = store.nickProfileDir('clean-codex-2');
  const validAgDir = store.nickProfileDir('clean-ag-2');
  store.writeJson(store.FILES.nicks, {
    version: 1,
    nicks: [
      { id: 'bddevlab', label: 'BDDevLab', provider: 'chatgpt', authMode: 'byom-api', modelIds: ['byom/x'] },
      { id: 'custom-bdv', label: 'BDVDevLab API', provider: 'antigravity', authMode: 'ag-profile', profileDir: validAgDir },
      { id: 'chatgpt1', label: 'ChatGPT 1', provider: 'chatgpt', authMode: 'codex-home', profileDir: validCodexDir },
      { id: 'gpt-5812f5', label: 'Nick ChatGPT 1', provider: 'chatgpt', authMode: 'byom-chatgpt', byomAccountId: '5812f5' },
      { id: 'api-legacy', label: 'Nick API (BYOM)', provider: 'claude', authMode: 'byom-api' },
      { id: 'clean-codex-2', label: 'GPT · Codex #2', provider: 'openai', authMode: 'codex-home', profileDir: validCodexDir, email: 'cx2@example.com' },
      { id: 'clean-ag-2', label: 'Antigravity #2', provider: 'antigravity', authMode: 'ag-profile', profileDir: validAgDir, email: 'ag2@example.com' },
    ],
  });

  const loadedNicks = store.loadNicks();
  assert.deepStrictEqual(
    loadedNicks.map((n) => n.id),
    ['clean-codex-2', 'clean-ag-2']
  );
  assert.strictEqual(loadedNicks[0].provider, 'gpt');
  assert.strictEqual(loadedNicks[1].provider, 'antigravity');
});

test('normalizePlanTier & canonicalizeCockpitModelMetric map real Cockpit tiers and parenthesized metrics accurately', () => {
  assert.strictEqual(status.normalizePlanTier('g1-ultra-tier'), 'ULTRA');
  assert.strictEqual(status.normalizePlanTier('g1-pro-tier'), 'PRO');
  assert.strictEqual(status.normalizePlanTier('free-tier'), 'FREE');
  assert.strictEqual(status.normalizePlanTier('plus'), 'PLUS');
  assert.strictEqual(status.normalizePlanTier('team'), 'PRO');
  assert.strictEqual(status.normalizePlanTier('business'), 'PRO');
  assert.strictEqual(status.normalizePlanTier('enterprise'), 'PRO');

  assert.strictEqual(status.canonicalizeCockpitModelMetric('claude-opus-5.5-(high)'), 'claude-opus-5-5-high');
  assert.strictEqual(status.canonicalizeCockpitModelMetric('claude-sonnet-5.5-(medium)'), 'claude-sonnet-5-5-medium');
  assert.strictEqual(status.canonicalizeCockpitModelMetric('gemini-4-carbon-(high)'), 'gemini-4-carbon-high');
  assert.strictEqual(status.canonicalizeCockpitModelMetric('gemini-4-hydrogen-(xhigh)'), 'gemini-4-hydrogen-xhigh');
  assert.strictEqual(status.canonicalizeCockpitModelMetric('gemini-4-neon-(low)'), 'gemini-4-neon-low');
  assert.strictEqual(status.canonicalizeCockpitModelMetric('gemini-5h'), '');
  assert.strictEqual(status.canonicalizeCockpitModelMetric('gemini-3.8-flash-tiered'), '');

  // GPT · Codex FREE plan gets only codex-mini-latest
  const freeGpt = status.buildGptCodexModelsForPlan({ planTier: 'FREE', shortPct: 50, weeklyPct: 80 });
  assert.deepStrictEqual(freeGpt.map((m) => m.id), ['codex-mini-latest']);
  assert.strictEqual(freeGpt[0].quotaPercent, 50);
  assert.strictEqual(freeGpt[0].weeklyPercent, 80);
});

test('availableNickModels & readyQuotaPct support UI ready-threshold range slider and clean prompt generation', async () => {
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-nicks-proj-'));
  const syntheticCatalog = [
    {
      id: 'ag-default',
      label: 'AG Ultra 60%',
      email: 'u60@example.com',
      provider: 'antigravity',
      authMode: 'ag-default',
      cockpitAccountId: 'ck-1',
      planTier: 'ULTRA',
      isCurrent: true,
      readyState: 'ready',
      isReady: true,
      cockpitReady: true,
      canActivate: true,
      canSwitchAndPin: true,
      canAutoSeedWindow: true,
      readyQuotaPct: 60,
      loggedIn: true,
      canPin: true,
      models: [{ id: 'gemini-4-carbon-high', quotaRemaining: '60%', weeklyRemaining: '70%' }],
      availableModels: [{ id: 'gemini-4-carbon-high', quotaRemaining: '60%', quotaPercent: 60, weeklyRemaining: '70%', weeklyPercent: 70 }],
    },
    {
      id: 'ag-ck-high',
      label: 'AG Ultra 93%',
      email: 'u93@example.com',
      provider: 'antigravity',
      authMode: 'ag-profile',
      cockpitAccountId: 'ck-2',
      planTier: 'ULTRA',
      isCurrent: false,
      readyState: 'ready',
      isReady: true,
      cockpitReady: true,
      canActivate: true,
      canSwitchAndPin: true,
      canAutoSeedWindow: true,
      readyQuotaPct: 93,
      loggedIn: false,
      canPin: false,
      models: [{ id: 'gemini-4-neon-high', quotaRemaining: '93%', weeklyRemaining: '86%' }],
      availableModels: [{ id: 'gemini-4-neon-high', quotaRemaining: '93%', quotaPercent: 93, weeklyRemaining: '86%', weeklyPercent: 86 }],
    },
    {
      id: 'codex-default',
      label: 'GPT · Codex Exhausted',
      email: 'cx0@example.com',
      provider: 'gpt',
      authMode: 'codex-default',
      planTier: 'PLUS',
      isCurrent: true,
      readyState: 'exhausted',
      isReady: false,
      canActivate: true,
      canSwitchAndPin: false,
      readyQuotaPct: 0,
      loggedIn: true,
      canPin: false,
      models: [{ id: 'gpt-5.3-codex', quotaRemaining: '0%', weeklyRemaining: '20%' }],
      availableModels: [],
    },
  ];

  const readyList = store.availableNickModels(syntheticCatalog);
  assert.strictEqual(readyList.length, 2);
  assert.strictEqual(readyList.filter((n) => n.readyQuotaPct >= 75).length, 1);
  assert.strictEqual(readyList.filter((n) => n.readyQuotaPct >= 75)[0].email, 'u93@example.com');

  // Case (a): Single non-current Cockpit Google account (`ag-ck-high` alone) -> auto-switched via Cockpit, runs as `swarm_worker`
  const singleCkTask = store.normalizeTask({
    title: 'Single Cockpit Google Account',
    project: projDir,
    agents: [
      { name: 'solo-lead', nickId: 'ag-ck-high', model: 'gemini-4-neon-high', mission: 'Build API' },
      { name: 'solo-peer', nickId: 'ag-ck-high', model: 'gemini-4-neon-high', mission: 'Write unit tests' },
    ],
  });
  const vSingle = store.validateTask(singleCkTask, null, syntheticCatalog);
  assert.strictEqual(vSingle.ok, true, vSingle.errors.join('; '));
  assert.strictEqual(vSingle.distinctAgCount, 1);
  assert.strictEqual(vSingle.hasSecondaryAgWindow, false);

  const singlePrompt = prompt.buildTaskPrompt(singleCkTask, 'models.json', syntheticCatalog);
  assert.match(singlePrompt, /"launchMechanism":\s*"swarm_worker"/);
  assert.doesNotMatch(singlePrompt, /"launchMechanism":\s*"ag_isolated_instance"/);
  assert.strictEqual(prompt.buildSecondaryAgPrompt(singleCkTask, 'models.json', syntheticCatalog), null);

  // Case (b): Pairing 2 DIFFERENT Google accounts (`ag-default` + `ag-ck-high` with `canAutoSeedWindow: true`) in the same task ->
  // Option 1 validates immediately even before isolated profile is signed in, while an unlogged local profile without Cockpit is still rejected!
  const task = store.normalizeTask({
    title: 'Clean v1.0 Dual Google Prompt',
    project: projDir,
    agents: [
      { name: 'backend', nickId: 'ag-default', model: 'gemini-4-carbon-high', mission: 'Build API' },
      { name: 'worker2', nickId: 'ag-ck-high', model: 'gemini-4-neon-high', mission: 'Verify UI' },
    ],
  });
  const vAutoSeed = store.validateTask(task, null, syntheticCatalog);
  assert.strictEqual(vAutoSeed.ok, true, vAutoSeed.errors.join('; '));
  assert.strictEqual(vAutoSeed.distinctAgCount, 2);
  assert.strictEqual(vAutoSeed.hasSecondaryAgWindow, true);

  const localUnloggedOnlyCatalog = [
    ...syntheticCatalog,
    {
      id: 'ag-local-unlogged-2',
      label: 'Local Unlogged #2',
      email: 'local2@example.com',
      provider: 'antigravity',
      authMode: 'ag-profile',
      profileDir: store.nickProfileDir('ag-local-unlogged-2'),
      cockpitAccountId: null,
      cockpitReady: false,
      canAutoSeedWindow: false,
      canSwitchAndPin: false,
      readyState: 'ready',
      isReady: false,
      loggedIn: false,
      canPin: false,
      models: [{ id: 'gemini-4-neon-high' }],
      availableModels: [{ id: 'gemini-4-neon-high' }],
    },
  ];
  const vLocalUnlogged = store.validateTask(
    store.normalizeTask({
      title: 'Blocked Unlogged Local Secondary',
      project: projDir,
      agents: [
        { name: 'backend', nickId: 'ag-default', model: 'gemini-4-carbon-high', mission: 'Build API' },
        { name: 'worker2', nickId: 'ag-local-unlogged-2', model: 'gemini-4-neon-high', mission: 'Verify UI' },
      ],
    }),
    null,
    localUnloggedOnlyCatalog
  );
  assert.strictEqual(vLocalUnlogged.ok, false);
  assert.ok(vLocalUnlogged.errors.some((e) => /cửa sổ phụ/.test(e)));

  const loggedDualCatalog = syntheticCatalog.map((n) =>
    n.id === 'ag-ck-high' ? { ...n, loggedIn: true, canPin: true } : n
  );
  const v = store.validateTask(task, null, loggedDualCatalog);
  assert.strictEqual(v.ok, true, v.errors.join('; '));
  assert.strictEqual(v.distinctAgCount, 2);
  assert.strictEqual(v.hasSecondaryAgWindow, true);

  const outPrompt = prompt.buildTaskPrompt(task, 'models.json', loggedDualCatalog);
  assert.doesNotMatch(outPrompt, /agy-byom|byom-chatgpt|byom-api|byomAccountId|byomProviderId/i);

  const manifestMatch = outPrompt.match(/AGY_EXECUTION_MANIFEST:\s*```json\s*([\s\S]*?)\s*```/);
  assert.ok(manifestMatch, 'Prompt must embed AGY_EXECUTION_MANIFEST JSON');
  const parsedManifest = JSON.parse(manifestMatch[1]);
  const backendEntry = parsedManifest.agents.find((a) => a.name === 'backend');
  const worker2Entry = parsedManifest.agents.find((a) => a.name === 'worker2');
  assert.strictEqual(backendEntry.launchMechanism, 'swarm_worker');
  assert.strictEqual(worker2Entry.launchMechanism, 'ag_isolated_instance');
  assert.ok(worker2Entry.profileDir && worker2Entry.profileDir.includes('ag-ck-high'));
  assert.match(outPrompt, /@worker2 \(`launchMechanism: "ag_isolated_instance"`, `ag-profile`\): phần việc của cửa sổ Antigravity độc lập/);
  assert.match(outPrompt, /trên nhánh `feat\/worker2` \(chạy song song ở cửa sổ Antigravity #2/);

  const secPrompt = prompt.buildSecondaryAgPrompt(task, 'models.json', syntheticCatalog);
  assert.ok(secPrompt, 'Dual Google accounts must produce a secondary Antigravity window prompt');
  assert.ok(secPrompt.includes('@worker2'));
  assert.ok(!secPrompt.includes('@backend'));
  assert.match(secPrompt, /u93@example\.com/);
  assert.match(secPrompt, /Pre-flight Cửa sổ độc lập BẮT BUỘC.*--user-data-dir/);

  // Case (c): Pairing 2 Cockpit Google accounts where NEITHER is `isCurrent` (`ag-ck-high` + `ag-ck-second`) ->
  // first Cockpit nick in `task.agents` becomes `primarySwarmNickId` (`swarm_worker`), second becomes `ag_isolated_instance`!
  const dualInactiveCatalog = [
    ...syntheticCatalog,
    {
      id: 'ag-ck-second',
      label: 'AG Pro 80%',
      email: 'u80@example.com',
      provider: 'antigravity',
      authMode: 'ag-profile',
      cockpitAccountId: 'ck-3',
      planTier: 'PRO',
      isCurrent: false,
      readyState: 'ready',
      isReady: true,
      cockpitReady: true,
      canActivate: true,
      canSwitchAndPin: true,
      canAutoSeedWindow: true,
      readyQuotaPct: 80,
      loggedIn: false,
      canPin: false,
      models: [{ id: 'gemini-4-carbon-high', quotaRemaining: '80%', weeklyRemaining: '85%' }],
      availableModels: [{ id: 'gemini-4-carbon-high', quotaRemaining: '80%', quotaPercent: 80, weeklyRemaining: '85%', weeklyPercent: 85 }],
    },
    {
      id: 'ag-adc-cli',
      label: 'ADC CLI Isolated',
      email: 'adc@example.com',
      provider: 'antigravity',
      authMode: 'ag-adc',
      gcpProject: 'demo-gcp-1',
      planTier: 'PRO',
      isCurrent: false,
      readyState: 'ready',
      isReady: true,
      loggedIn: true,
      canPin: true,
      readyQuotaPct: 100,
      models: [{ id: 'gemini-4-carbon-high' }],
      availableModels: [{ id: 'gemini-4-carbon-high' }],
    },
  ];

  const dualInactiveTask = store.normalizeTask({
    title: 'Two Inactive Cockpit Accounts',
    project: projDir,
    agents: [
      { name: 'first-ck', nickId: 'ag-ck-high', model: 'gemini-4-neon-high', mission: 'Auto-switched main' },
      { name: 'second-ck', nickId: 'ag-ck-second', model: 'gemini-4-carbon-high', mission: 'Isolated window #2' },
    ],
  });
  const planInactive = prompt.planTaskAgExecution(dualInactiveTask, dualInactiveCatalog);
  assert.deepStrictEqual(planInactive, {
    primarySwarmNickId: 'ag-ck-high',
    isolatedWindowNickIds: ['ag-ck-second'],
  });
  const dualInactivePrompt = prompt.buildTaskPrompt(dualInactiveTask, 'models.json', dualInactiveCatalog);
  const dualInactiveManifest = JSON.parse(dualInactivePrompt.match(/AGY_EXECUTION_MANIFEST:\s*```json\s*([\s\S]*?)\s*```/)[1]);
  assert.strictEqual(dualInactiveManifest.agents.find((a) => a.name === 'first-ck').launchMechanism, 'swarm_worker');
  assert.strictEqual(dualInactiveManifest.agents.find((a) => a.name === 'second-ck').launchMechanism, 'ag_isolated_instance');
  const secInactive = prompt.buildSecondaryAgPrompt(dualInactiveTask, 'models.json', dualInactiveCatalog);
  assert.ok(secInactive && secInactive.includes('@second-ck') && !secInactive.includes('@first-ck'));
  assert.match(secInactive, /u80@example\.com/);

  // Case (d): `ag-default` (or single `ag-ck-high`) + `ag-adc` -> `ag-adc` is excluded from OAuth window counting!
  const agPlusAdcTask = store.normalizeTask({
    title: 'OAuth AG + Google Cloud ADC CLI',
    project: projDir,
    agents: [
      { name: 'oauth-worker', nickId: 'ag-ck-high', model: 'gemini-4-neon-high', mission: 'Main OAuth worker' },
      { name: 'adc-worker', nickId: 'ag-adc-cli', model: 'gemini-4-carbon-high', mission: 'ADC CLI worker' },
    ],
  });
  const planAdc = prompt.planTaskAgExecution(agPlusAdcTask, dualInactiveCatalog);
  assert.deepStrictEqual(planAdc, {
    primarySwarmNickId: 'ag-ck-high',
    isolatedWindowNickIds: [],
  });
  const vAdc = store.validateTask(agPlusAdcTask, null, dualInactiveCatalog);
  assert.strictEqual(vAdc.ok, true, vAdc.errors.join('; '));
  assert.strictEqual(vAdc.distinctAgCount, 1);
  assert.strictEqual(vAdc.hasSecondaryAgWindow, false);
  const adcPrompt = prompt.buildTaskPrompt(agPlusAdcTask, 'models.json', dualInactiveCatalog);
  const adcManifest = JSON.parse(adcPrompt.match(/AGY_EXECUTION_MANIFEST:\s*```json\s*([\s\S]*?)\s*```/)[1]);
  assert.strictEqual(adcManifest.agents.find((a) => a.name === 'oauth-worker').launchMechanism, 'swarm_worker');
  assert.strictEqual(adcManifest.agents.find((a) => a.name === 'adc-worker').launchMechanism, 'agy_adc_isolated');
  assert.strictEqual(prompt.buildSecondaryAgPrompt(agPlusAdcTask, 'models.json', dualInactiveCatalog), null);

  // Case (e): Single local non-switchable `ag-profile` (`!canSwitchAndPin` / no `cockpitAccountId`, `isCurrent: false`) ->
  // MUST get `primarySwarmNickId: null` and `ag_isolated_instance` + secondary window prompt (never sent to main session)!
  const localOnlyProfDir = store.nickProfileDir('local-ag-only');
  const localProfileCatalog = [
    ...dualInactiveCatalog,
    {
      id: 'local-ag-only',
      label: 'Local Isolated Window Only',
      email: 'local.only@example.com',
      provider: 'antigravity',
      authMode: 'ag-profile',
      profileDir: localOnlyProfDir,
      cockpitAccountId: null,
      planTier: 'PRO',
      isCurrent: false,
      readyState: 'ready',
      isReady: true,
      cockpitReady: false,
      canActivate: false,
      canSwitchAndPin: false,
      readyQuotaPct: 100,
      loggedIn: true,
      canPin: true,
      models: [{ id: 'gemini-4-carbon-high' }],
      availableModels: [{ id: 'gemini-4-carbon-high' }],
    },
  ];

  const singleLocalIsolatedTask = store.normalizeTask({
    title: 'Single Local Non-Switchable AG Profile',
    project: projDir,
    agents: [{ name: 'iso-only', nickId: 'local-ag-only', model: 'gemini-4-carbon-high', mission: 'Run in isolated window' }],
  });
  const planSingleLocal = prompt.planTaskAgExecution(singleLocalIsolatedTask, localProfileCatalog);
  assert.deepStrictEqual(planSingleLocal, {
    primarySwarmNickId: null,
    isolatedWindowNickIds: ['local-ag-only'],
  });
  const vSingleLocal = store.validateTask(singleLocalIsolatedTask, null, localProfileCatalog);
  assert.strictEqual(vSingleLocal.ok, true, vSingleLocal.errors.join('; '));
  assert.strictEqual(vSingleLocal.hasSecondaryAgWindow, true);
  const singleLocalPrompt = prompt.buildTaskPrompt(singleLocalIsolatedTask, 'models.json', localProfileCatalog);
  const singleLocalManifest = JSON.parse(singleLocalPrompt.match(/AGY_EXECUTION_MANIFEST:\s*```json\s*([\s\S]*?)\s*```/)[1]);
  assert.strictEqual(singleLocalManifest.agents[0].launchMechanism, 'ag_isolated_instance');
  const singleLocalSecPrompt = prompt.buildSecondaryAgPrompt(singleLocalIsolatedTask, 'models.json', localProfileCatalog);
  assert.ok(singleLocalSecPrompt && singleLocalSecPrompt.includes('@iso-only'));
  assert.match(singleLocalSecPrompt, /local\.only@example\.com/);

  // Converse: Single Cockpit switchable nick (`canSwitchAndPin && cockpitAccountId`, even when `loggedIn: true`) stays `swarm_worker`!
  const loggedSwitchableCatalog = localProfileCatalog.map((n) =>
    n.id === 'ag-ck-high' ? { ...n, loggedIn: true, canPin: true } : n
  );
  const singleLoggedCkTask = store.normalizeTask({
    title: 'Single Logged-In But Switchable Cockpit Nick',
    project: projDir,
    agents: [{ name: 'ck-logged', nickId: 'ag-ck-high', model: 'gemini-4-neon-high', mission: 'Switch via Cockpit' }],
  });
  assert.deepStrictEqual(prompt.planTaskAgExecution(singleLoggedCkTask, loggedSwitchableCatalog), {
    primarySwarmNickId: 'ag-ck-high',
    isolatedWindowNickIds: [],
  });
  assert.strictEqual(prompt.buildSecondaryAgPrompt(singleLoggedCkTask, 'models.json', loggedSwitchableCatalog), null);

  // Pairing `[local-ag-only, ag-ck-high]` (non-switchable listed FIRST) picks `ag-ck-high` as primary and keeps `local-ag-only` isolated!
  const localFirstThenCkTask = store.normalizeTask({
    title: 'Local Non-Switchable First + Cockpit Second',
    project: projDir,
    agents: [
      { name: 'iso-first', nickId: 'local-ag-only', model: 'gemini-4-carbon-high', mission: 'Isolated' },
      { name: 'ck-second', nickId: 'ag-ck-high', model: 'gemini-4-neon-high', mission: 'Main via Cockpit' },
    ],
  });
  assert.deepStrictEqual(prompt.planTaskAgExecution(localFirstThenCkTask, localProfileCatalog), {
    primarySwarmNickId: 'ag-ck-high',
    isolatedWindowNickIds: ['local-ag-only'],
  });
});
