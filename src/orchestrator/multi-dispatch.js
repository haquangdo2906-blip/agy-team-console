'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function computePromptHash(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 16);
}

function normEmailLower(email) {
  return typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : null;
}
const store = require('../lib/store');
const status = require('../lib/status');
const swarm = require('../lib/swarm');
const office = require('../lib/office');
const lsDaemonRegistry = require('../providers/ls-daemon-registry');
const surfaceLauncher = require('../providers/surface-launcher');
const planner = require('./execution-planner');
const promptBuilder = require('./prompt-builder');

let defaultCockpit = null;
try {
  defaultCockpit = require('../lib/cockpit');
} catch {
  defaultCockpit = null;
}

let defaultCockpitWsClient = null;
try {
  defaultCockpitWsClient = require('../providers/cockpit-ws-client');
} catch {
  defaultCockpitWsClient = null;
}

let defaultVscdbInjector = null;
try {
  defaultVscdbInjector = require('../providers/vscdb-injector');
} catch {
  defaultVscdbInjector = null;
}

let defaultRedact = null;
try {
  defaultRedact = require('../core/redact');
} catch {
  defaultRedact = null;
}

let defaultEventBus = null;
try {
  defaultEventBus = require('../core/event-bus');
} catch {
  defaultEventBus = null;
}

function redactTextSafe(rawErr, statusImpl) {
  const msg = String(rawErr || '');
  if (statusImpl && typeof statusImpl.redactSecrets === 'function') {
    return statusImpl.redactSecrets(msg);
  }
  if (defaultRedact && typeof defaultRedact.redactSecrets === 'function') {
    return defaultRedact.redactSecrets(msg);
  }
  if (typeof office.redactSecrets === 'function') {
    return office.redactSecrets(msg);
  }
  return msg;
}

function emitStateEventSafe(eventBusImpl, type, payload) {
  try {
    if (eventBusImpl && typeof eventBusImpl.emitStateEvent === 'function') {
      eventBusImpl.emitStateEvent(type, payload);
    } else if (eventBusImpl && typeof eventBusImpl.emit === 'function') {
      eventBusImpl.emit('state:event', { type, payload });
    }
  } catch {
    // ignore event bus failures
  }
}

function defaultAgConversationsDir() {
  if (fs.existsSync(swarm.DEFAULT_CONVERSATIONS_ROOT)) return swarm.DEFAULT_CONVERSATIONS_ROOT;
  const parent = path.dirname(swarm.DEFAULT_CONVERSATIONS_ROOT);
  if (fs.existsSync(parent)) {
    try {
      fs.mkdirSync(swarm.DEFAULT_CONVERSATIONS_ROOT, { recursive: true });
      return swarm.DEFAULT_CONVERSATIONS_ROOT;
    } catch {
      // fall through
    }
  }
  return os.homedir();
}

function healTaskConversationPath(rawTask) {
  if (!rawTask || typeof rawTask !== 'object') return rawTask;
  const parsed = typeof swarm.extractConvIdFromPath === 'function' ? swarm.extractConvIdFromPath(rawTask.project) : null;
  if (!parsed) return rawTask;
  return {
    ...rawTask,
    project: parsed.dir,
    conversationId: rawTask.conversationId || parsed.convId,
    chatMode: 'existing',
  };
}

async function resolveGptConnectedFlag(explicitByom = null, statusImpl = status) {
  if (explicitByom && explicitByom.ok && Array.isArray(explicitByom.accounts) && explicitByom.accounts.some((a) => a.status === 'connected' && a.active !== false)) {
    return true;
  }
  if (statusImpl && typeof statusImpl.getCodexStatus === 'function') {
    try {
      const cx = await statusImpl.getCodexStatus();
      if (cx && cx.loggedIn) return true;
    } catch {
      // ignore
    }
  }
  if (!explicitByom && statusImpl && typeof statusImpl.getByomAccounts === 'function') {
    try {
      const byom = await statusImpl.getByomAccounts();
      if (byom && byom.ok && Array.isArray(byom.accounts) && byom.accounts.some((a) => a.status === 'connected' && a.active !== false)) {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

async function autoSwitchCockpitNickForTask(normalized, nicks, forceDirectSwitch = null, deps = null) {
  const dispatchTask = planner.cloneTaskForDispatch(normalized);
  const ckImpl = deps && deps.cockpit !== undefined ? deps.cockpit : defaultCockpit;
  const agImpl = (deps && deps.ag) || lsDaemonRegistry;
  const resolveCatalogFn =
    deps && typeof deps.resolveNickCatalog === 'function'
      ? deps.resolveNickCatalog
      : deps && deps.status && typeof deps.status.resolveNickCatalog === 'function'
      ? (savedList) => deps.status.resolveNickCatalog(savedList)
      : typeof status.resolveNickCatalog === 'function'
      ? (savedList) => status.resolveNickCatalog(savedList)
      : null;
  const loadNicksFn =
    deps && typeof deps.loadNicks === 'function'
      ? deps.loadNicks
      : deps && deps.store && typeof deps.store.loadNicks === 'function'
      ? () => deps.store.loadNicks()
      : typeof store.loadNicks === 'function'
      ? () => store.loadNicks()
      : () => [];
  const refreshModelsFn =
    deps && typeof deps.refreshModelsLive === 'function'
      ? deps.refreshModelsLive
      : typeof status.refreshModelsLive === 'function'
      ? () => status.refreshModelsLive(store.FILES.models)
      : null;
  const retryDelayMs = deps && Number.isFinite(deps.retryDelayMs) ? Math.max(0, Number(deps.retryDelayMs)) : 250;

  if (!ckImpl || typeof ckImpl.switchCockpitAccount !== 'function') {
    return { switched: false, nicks, dispatchTask };
  }
  if (!Array.isArray(nicks) || !dispatchTask || !Array.isArray(dispatchTask.agents) || dispatchTask.agents.length === 0) {
    return { switched: false, nicks, dispatchTask };
  }

  const nickMap = planner.buildNickLookupMap(nicks);
  const agOAuthNicksInTask = [];
  const seenAcctKeys = new Set();
  for (const agent of dispatchTask.agents) {
    const n = agent && agent.nickId ? planner.findNick(nickMap, agent.nickId) : null;
    if (planner.isAgOauthWindowNick(n)) {
      const acctKey = planner.canonicalAgAccountKey(n);
      if (acctKey && !seenAcctKeys.has(acctKey)) {
        seenAcctKeys.add(acctKey);
        agOAuthNicksInTask.push(n);
      }
    }
  }
  if (agOAuthNicksInTask.length === 0) {
    return { switched: false, nicks, dispatchTask };
  }

  const hasCurrentAgInTask = agOAuthNicksInTask.some((n) => n.isCurrent === true || String(n.id) === 'ag-default');
  let candidate = null;
  if (!hasCurrentAgInTask && forceDirectSwitch !== false) {
    candidate = agOAuthNicksInTask.find((n) => !n.isCurrent && Boolean(n.canSwitchAndPin && n.cockpitAccountId)) || null;
  }

  if (!candidate) {
    return { switched: false, nicks, dispatchTask };
  }

  const targetDisplay = candidate.email || candidate.label || candidate.id;
  const swRes = await ckImpl.switchCockpitAccount(candidate.cockpitAccountId);
  if (!swRes || swRes.ok === false) {
    throw new Error(
      (swRes && swRes.error) || `Không chuyển được sang tài khoản ${targetDisplay} qua Cockpit Tools.`
    );
  }
  if (typeof agImpl.invalidateDaemonCache === 'function') agImpl.invalidateDaemonCache();
  if (typeof lsDaemonRegistry.invalidateDaemonCache === 'function' && agImpl !== lsDaemonRegistry) {
    lsDaemonRegistry.invalidateDaemonCache();
  }
  if (refreshModelsFn) {
    await Promise.resolve(refreshModelsFn()).catch(() => {});
  }

  const saved = loadNicksFn();
  let refreshedNicks = nicks;
  let remappedTarget = null;
  const maxRetries = 3;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0 && retryDelayMs > 0) {
      await new Promise((r) => setTimeout(r, retryDelayMs));
    }
    refreshedNicks = resolveCatalogFn ? await resolveCatalogFn(saved) : nicks;
    remappedTarget = Array.isArray(refreshedNicks)
      ? refreshedNicks.find(
          (rn) =>
            rn &&
            rn.cockpitAccountId === candidate.cockpitAccountId &&
            (Boolean(rn.isCurrent) || rn.id === 'ag-default')
        ) || null
      : null;
    if (remappedTarget) break;
  }

  if (!remappedTarget || remappedTarget.cockpitAccountId !== candidate.cockpitAccountId) {
    throw new Error(
      `Cockpit Tools chưa xác nhận tài khoản chính khớp ${targetDisplay}; đã dừng để tránh gửi nhầm sang tài khoản cũ.`
    );
  }

  // Remap ONLY on the transient `dispatchTask` copy — NEVER mutate `normalized` that gets persisted to store!
  if (remappedTarget.id && remappedTarget.id !== candidate.id) {
    for (const agent of dispatchTask.agents) {
      if (agent && planner.nickMatchesId(candidate, agent.nickId)) {
        agent.nickId = remappedTarget.id;
      }
    }
  }
  return {
    switched: true,
    switchedTo: targetDisplay,
    remappedNickId: remappedTarget.id || candidate.id,
    nicks: refreshedNicks,
    dispatchTask,
  };
}

function findMatchingTokenAccount(accountsList, nick, email) {
  if (!Array.isArray(accountsList)) return null;
  const targetCkId = nick && nick.cockpitAccountId ? String(nick.cockpitAccountId).trim() : '';
  const targetEmail = email ? String(email).trim().toLowerCase() : '';
  return (
    accountsList.find((acc) => {
      if (!acc || typeof acc !== 'object') return false;
      const aid = String(acc.id || acc.account_id || acc.accountId || '').trim();
      const aemail = String(acc.email || '').trim().toLowerCase();
      if (targetCkId && aid && aid === targetCkId) return true;
      if (targetEmail && aemail && aemail === targetEmail) return true;
      return false;
    }) || null
  );
}

async function fetchAccountsWithTokensSafe(wsClientImpl) {
  if (!wsClientImpl) return [];
  if (typeof wsClientImpl.getAccountsWithTokens === 'function') {
    const res = await wsClientImpl.getAccountsWithTokens();
    if (Array.isArray(res)) return res;
    if (res && Array.isArray(res.accounts)) return res.accounts;
  }
  return [];
}

async function seedAndLaunchSecondaryWindow(item, normalized, context) {
  const {
    registryImpl,
    launcherImpl,
    wsClientImpl,
    vscdbImpl,
    daemonDir,
    env,
    waitTimeoutMs,
    waitPollMs,
  } = context;

  let profileDir = item.profileDir;
  if (launcherImpl && typeof launcherImpl.resolveProfileDir === 'function') {
    try {
      profileDir = launcherImpl.resolveProfileDir(item.nick);
    } catch {
      // Keep profileDir hint if nick is a test fixture outside AGY_TEAM_DATA
    }
  }

  if (vscdbImpl && typeof vscdbImpl.injectAccountToProfile === 'function' && profileDir) {
    let tokenAccount = null;
    if (wsClientImpl) {
      const accountsWithTokens = await fetchAccountsWithTokensSafe(wsClientImpl).catch(() => []);
      tokenAccount = findMatchingTokenAccount(accountsWithTokens, item.nick, item.email);
    }
    if (tokenAccount) {
      await vscdbImpl.injectAccountToProfile(profileDir, tokenAccount);
    }
  }

  if (launcherImpl && typeof launcherImpl.openIsolatedAntigravity === 'function') {
    launcherImpl.openIsolatedAntigravity(
      { ...item.nick, ...(profileDir ? { profileDir } : {}) },
      { projectDir: normalized.project }
    );
  }

  if (item.email && typeof registryImpl.waitForDaemonByEmail === 'function') {
    return registryImpl.waitForDaemonByEmail(item.email, {
      timeoutMs: waitTimeoutMs,
      pollMs: waitPollMs,
      daemonDir,
      env,
    });
  }
  return null;
}

function findPrevSecondarySession(prevSessions, item) {
  if (!Array.isArray(prevSessions)) return null;
  return (
    prevSessions.find(
      (s) =>
        s &&
        ((item.nickId && s.nickId === item.nickId) ||
          (item.accountKey && s.accountKey === item.accountKey) ||
          (item.email && s.email && String(s.email).toLowerCase() === String(item.email).toLowerCase()))
    ) || null
  );
}

async function dispatchSecondaryWindowItem(item, normalized, context) {
  const { registryImpl, statusImpl, daemonDir, env, retryPartialOnly } = context;
  const previousSessions = Array.isArray(normalized.secondarySessions) ? normalized.secondarySessions : [];
  const prevMatch = findPrevSecondarySession(previousSessions, item);
  const prevConvId =
    prevMatch && typeof prevMatch.conversationId === 'string' && prevMatch.conversationId.trim()
      ? prevMatch.conversationId.trim()
      : null;
  const itemPromptHash = computePromptHash(item.prompt);
  const itemEmailLower = normEmailLower(item.email);
  const prevEmailLower = normEmailLower(prevMatch && prevMatch.email);
  const secIdentityMatches = Boolean(
    prevMatch &&
      (!item.accountKey || !prevMatch.accountKey || prevMatch.accountKey === item.accountKey) &&
      (!itemEmailLower || !prevEmailLower || prevEmailLower === itemEmailLower) &&
      (!prevMatch.promptHash || prevMatch.promptHash === itemPromptHash)
  );

  if (retryPartialOnly && prevMatch && prevMatch.pushed === true && prevConvId && secIdentityMatches) {
    return {
      nickId: prevMatch.nickId || item.nickId,
      accountKey: prevMatch.accountKey || item.accountKey,
      email: prevMatch.email || item.email,
      conversationId: prevConvId,
      daemonPid: Number.isInteger(prevMatch.daemonPid) ? prevMatch.daemonPid : null,
      promptHash: prevMatch.promptHash || itemPromptHash,
      dispatchedAt: prevMatch.dispatchedAt || normalized.runStartedAt || new Date().toISOString(),
      pushed: true,
      error: null,
    };
  }

  const existingConvId = normalized.chatMode === 'existing' && prevConvId ? prevConvId : null;
  const dispatchedAt = new Date().toISOString();

  try {
    let targetDaemon = null;
    if (item.email && typeof registryImpl.findDaemonByEmail === 'function') {
      targetDaemon = await registryImpl.findDaemonByEmail(item.email, { daemonDir, env });
    }
    if (!targetDaemon) {
      targetDaemon = await seedAndLaunchSecondaryWindow(item, normalized, context);
    }
    if (!targetDaemon) {
      throw new Error(`Không tìm thấy daemon Antigravity cho cửa sổ phụ ${item.email || item.nickId}`);
    }
    if (typeof registryImpl.dispatchToDaemon !== 'function') {
      throw new Error('Registry không hỗ trợ dispatchToDaemon');
    }
    const pushRes = await registryImpl.dispatchToDaemon(
      targetDaemon,
      {
        title: `Việc: ${normalized.title} (${item.email || item.nickId})`,
        model: item.model,
        prompt: item.prompt,
        chatMode: existingConvId ? 'existing' : 'new',
        conversationId: existingConvId,
      },
      env
    );
    return {
      nickId: item.nickId,
      accountKey: item.accountKey,
      email: item.email,
      conversationId: (pushRes && (pushRes.conversationId || pushRes.id)) || existingConvId || null,
      daemonPid: (pushRes && pushRes.daemonPid) || targetDaemon.daemonPid || null,
      promptHash: itemPromptHash,
      dispatchedAt,
      pushed: true,
      error: null,
    };
  } catch (err) {
    const rawMsg = (err && err.message) || String(err || 'Lỗi đẩy cửa sổ phụ');
    return {
      nickId: item.nickId,
      accountKey: item.accountKey,
      email: item.email,
      conversationId: existingConvId || null,
      daemonPid: null,
      promptHash: itemPromptHash,
      dispatchedAt: null,
      pushed: false,
      error: redactTextSafe(rawMsg, statusImpl),
    };
  }
}

function sanitizeSecondarySessionsList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((s) => s && typeof s === 'object')
    .map((s) => ({
      nickId: s.nickId || null,
      accountKey: s.accountKey || null,
      email: s.email || null,
      conversationId: s.conversationId || null,
      daemonPid: Number.isInteger(s.daemonPid) ? s.daemonPid : null,
      ...(typeof s.promptHash === 'string' ? { promptHash: s.promptHash } : {}),
      ...(typeof s.dispatchedAt === 'string' ? { dispatchedAt: s.dispatchedAt } : {}),
      ...(s.skipped === true ? { skipped: true } : {}),
      pushed: Boolean(s.pushed),
      error: s.error || null,
    }));
}

function sanitizePrimarySession(ps) {
  if (!ps || typeof ps !== 'object') return null;
  return {
    nickId: ps.nickId || null,
    accountKey: ps.accountKey || null,
    email: ps.email || null,
    daemonPid: Number.isInteger(ps.daemonPid) ? ps.daemonPid : null,
    conversationId: ps.conversationId || null,
    ...(typeof ps.promptHash === 'string' ? { promptHash: ps.promptHash } : {}),
    ...(typeof ps.dispatchedAt === 'string' ? { dispatchedAt: ps.dispatchedAt } : {}),
    ...(ps.skipped === true ? { skipped: true } : {}),
    pushed: Boolean(ps.pushed),
    error: ps.error || null,
  };
}

function persistTaskWithMetadata(storeImpl, taskPatch) {
  const savedTask = storeImpl.upsertTask(taskPatch);
  if (!savedTask) return savedTask;

  const cleanSecs = Array.isArray(taskPatch.secondarySessions)
    ? sanitizeSecondarySessionsList(taskPatch.secondarySessions)
    : undefined;
  const cleanPrim = taskPatch.primarySession ? sanitizePrimarySession(taskPatch.primarySession) : undefined;
  const runVersion = Number.isInteger(taskPatch.runVersion) ? taskPatch.runVersion : undefined;
  const runStartedAt = typeof taskPatch.runStartedAt === 'string' ? taskPatch.runStartedAt : undefined;

  const extra = {
    ...(cleanSecs && cleanSecs.length ? { secondarySessions: cleanSecs } : {}),
    ...(cleanPrim ? { primarySession: cleanPrim } : {}),
    ...(runVersion !== undefined ? { runVersion } : {}),
    ...(runStartedAt !== undefined ? { runStartedAt } : {}),
  };

  const merged = { ...savedTask, ...extra };
  const needsFallbackSave =
    (extra.secondarySessions && !Array.isArray(savedTask.secondarySessions)) ||
    (extra.primarySession && !savedTask.primarySession) ||
    (extra.runVersion !== undefined && savedTask.runVersion !== extra.runVersion) ||
    (extra.runStartedAt !== undefined && savedTask.runStartedAt !== extra.runStartedAt);

  if (needsFallbackSave && typeof storeImpl.loadTasks === 'function' && typeof storeImpl.saveTasks === 'function') {
    try {
      const all = storeImpl.loadTasks();
      const idx = all.findIndex((t) => t && t.id === savedTask.id);
      if (idx >= 0) {
        all[idx] = { ...all[idx], ...extra };
        storeImpl.saveTasks(all);
      }
    } catch {
      // ignore if mock store does not support saveTasks
    }
  }
  return merged;
}

function detectPartialRetryState(normalized, rawInput) {
  if (rawInput && typeof rawInput === 'object' && rawInput.forceResendAll === true) {
    return false;
  }
  if (rawInput && typeof rawInput === 'object' && rawInput.retryUnconfirmed === true) {
    return true;
  }
  const prevPrimary = normalized && normalized.primarySession && typeof normalized.primarySession === 'object'
    ? normalized.primarySession
    : null;
  const prevSecs = Array.isArray(normalized && normalized.secondarySessions) ? normalized.secondarySessions : [];
  const hasFailedPrimary = Boolean(prevPrimary && prevPrimary.pushed === false);
  const hasFailedSec = prevSecs.some((s) => s && s.pushed === false);
  const hasConfirmedPrimary = Boolean(prevPrimary && prevPrimary.pushed === true && prevPrimary.conversationId);
  const hasConfirmedSec = prevSecs.some((s) => s && s.pushed === true && s.conversationId);
  return Boolean((hasFailedPrimary || hasFailedSec) && (hasConfirmedPrimary || hasConfirmedSec));
}

async function dispatchChatCore(rawInput, deps = null) {
  const storeImpl = (deps && deps.store) || store;
  const statusImpl = (deps && deps.status) || status;
  const agImpl = (deps && deps.ag) || lsDaemonRegistry;
  const registryImpl =
    (deps && deps.lsDaemonRegistry) ||
    (deps && deps.ag ? deps.ag : lsDaemonRegistry);
  const launcherImpl = (deps && deps.surfaceLauncher) || (deps && deps.accounts) || surfaceLauncher;
  const promptImpl = (deps && deps.prompt) || promptBuilder;
  const clipboardImpl = deps && deps.clipboard ? deps.clipboard : null;
  const wsClientImpl =
    deps && deps.cockpitWsClient !== undefined ? deps.cockpitWsClient : defaultCockpitWsClient;
  const vscdbImpl =
    deps && deps.vscdbInjector !== undefined ? deps.vscdbInjector : defaultVscdbInjector;
  const eventBusImpl =
    deps && deps.eventBus !== undefined ? deps.eventBus : defaultEventBus;
  const isSelftest = Boolean(deps && typeof deps.selftest === 'boolean' ? deps.selftest : process.argv.includes('--selftest'));
  const daemonDir =
    (deps && typeof deps.daemonDir === 'string' && deps.daemonDir.trim()) ||
    (rawInput && typeof rawInput === 'object' && typeof rawInput.daemonDir === 'string' && rawInput.daemonDir.trim()) ||
    null;
  const env = deps && deps.env !== undefined ? deps.env : process.env;
  const waitTimeoutMs = deps && Number.isFinite(deps.secondaryWaitTimeoutMs) ? deps.secondaryWaitTimeoutMs : 20000;
  const waitPollMs = deps && Number.isFinite(deps.secondaryWaitPollMs) ? deps.secondaryWaitPollMs : 500;

  const unpacked =
    rawInput && typeof rawInput === 'object' && rawInput.task && typeof rawInput.task === 'object'
      ? {
          ...rawInput.task,
          ...(rawInput.chatMode ? { chatMode: rawInput.chatMode } : {}),
          ...(rawInput.conversationId !== undefined ? { conversationId: rawInput.conversationId } : {}),
        }
      : rawInput || {};
  const forceDirectSwitch =
    rawInput && typeof rawInput === 'object' && typeof rawInput.autoActivateCockpit === 'boolean'
      ? rawInput.autoActivateCockpit
      : null;
  const autoLaunchSecondary =
    !(rawInput && typeof rawInput === 'object' && rawInput.autoLaunchSecondary === false);

  const healed = healTaskConversationPath(unpacked);
  const normalized = storeImpl.normalizeTask(healed);
  if (!normalized.project) normalized.project = defaultAgConversationsDir();

  // Carry forward runtime session metadata when caller passed a previously dispatched task
  if (healed && typeof healed === 'object') {
    if (healed.primarySession && !normalized.primarySession) normalized.primarySession = healed.primarySession;
    if (Array.isArray(healed.secondarySessions) && !normalized.secondarySessions) {
      normalized.secondarySessions = healed.secondarySessions;
    }
    if (Number.isInteger(healed.runVersion)) normalized.runVersion = healed.runVersion;
    if (typeof healed.runStartedAt === 'string') normalized.runStartedAt = healed.runStartedAt;
  }

  const savedNicks = typeof storeImpl.loadNicks === 'function' ? storeImpl.loadNicks() : [];
  let nicks = typeof statusImpl.resolveNickCatalog === 'function' ? await statusImpl.resolveNickCatalog(savedNicks) : [];
  const switchRes = await autoSwitchCockpitNickForTask(normalized, nicks, forceDirectSwitch, deps);
  nicks = switchRes.nicks;
  const dispatchTask = switchRes.dispatchTask || planner.cloneTaskForDispatch(normalized);

  const m = storeImpl.loadModels();
  const isGptConn =
    deps && typeof deps.gptConnected === 'boolean'
      ? deps.gptConnected
      : await resolveGptConnectedFlag(null, statusImpl);
  const ids = new Set(storeImpl.availableModels(m.models, { gptConnected: isGptConn }).map((x) => x.id));
  const v = storeImpl.validateTask(dispatchTask, ids, nicks);
  if (!v.ok) throw new Error(v.errors.join(' '));

  const modelsPath = (storeImpl.FILES && storeImpl.FILES.models) || store.FILES.models;
  const primaryPlan =
    typeof promptImpl.buildPrimaryDispatchPlan === 'function'
      ? promptImpl.buildPrimaryDispatchPlan(dispatchTask, modelsPath, nicks, { afterSwitch: true })
      : {
          plan: planner.planTaskAgExecution(dispatchTask, nicks, { afterSwitch: true }),
          pushPrimary: planner.shouldPushTaskToPrimaryChat(dispatchTask, nicks, { afterSwitch: true }),
          primarySwarmNickId: null,
          isolatedWindowNickIds: [],
          primaryNick: null,
          expectedEmail: null,
          primaryModel: planner.pickPrimarySwarmModel(dispatchTask, nicks, { afterSwitch: true }),
          prompt: promptImpl.buildTaskPrompt(dispatchTask, modelsPath, nicks),
        };
  const promptText = primaryPlan.prompt;
  const secondaryDispatches =
    typeof promptImpl.buildSecondaryDispatches === 'function'
      ? promptImpl.buildSecondaryDispatches(dispatchTask, modelsPath, nicks, { afterSwitch: true })
      : [];
  const secondaryPrompt =
    typeof promptImpl.buildSecondaryAgPrompt === 'function'
      ? promptImpl.buildSecondaryAgPrompt(dispatchTask, modelsPath, nicks)
      : null;

  const hasSecondaryWindow =
    Boolean(secondaryPrompt) ||
    secondaryDispatches.length > 0 ||
    (primaryPlan.isolatedWindowNickIds && primaryPlan.isolatedWindowNickIds.length > 0);

  const canRunSecondaryRpc =
    autoLaunchSecondary &&
    secondaryDispatches.length > 0 &&
    typeof registryImpl.findDaemonByEmail === 'function' &&
    typeof registryImpl.dispatchToDaemon === 'function';

  const retryPartialOnly = detectPartialRetryState(normalized, rawInput);
  const prevRunVersion = Number.isInteger(normalized.runVersion) && normalized.runVersion > 0 ? normalized.runVersion : 0;
  const runVersion = prevRunVersion + 1;
  const runStartedAt = new Date().toISOString();

  const primaryNickObj = primaryPlan.primaryNick || null;
  const primaryAccountKey =
    (primaryNickObj && (primaryNickObj.accountKey || planner.canonicalAgAccountKey(primaryNickObj))) || null;

  const secondaryContext = {
    registryImpl,
    launcherImpl,
    wsClientImpl,
    vscdbImpl,
    statusImpl,
    daemonDir,
    env,
    waitTimeoutMs,
    waitPollMs,
    retryPartialOnly,
  };

  if (!primaryPlan.pushPrimary) {
    const isolatedOut = String(secondaryPrompt || promptText || '');
    if (isolatedOut.length > 0 && clipboardImpl && typeof clipboardImpl.writeText === 'function') {
      clipboardImpl.writeText(isolatedOut);
    }

    const secondarySessions = canRunSecondaryRpc
      ? await Promise.all(
          secondaryDispatches.map((item) => dispatchSecondaryWindowItem(item, normalized, secondaryContext))
        )
      : [];
    const anySecPushed = secondarySessions.some((s) => s && s.pushed);

    const savedTask = persistTaskWithMetadata(storeImpl, {
      ...normalized,
      status: 'running',
      runVersion,
      runStartedAt,
      ...(secondarySessions.length ? { secondarySessions } : {}),
    });
    emitStateEventSafe(eventBusImpl, 'task:progress', {
      taskId: savedTask.id,
      status: savedTask.status,
      runVersion,
      runStartedAt,
      secondarySessions,
    });
    const mode = anySecPushed ? 'isolated-auto-pushed' : 'isolated-only';
    return {
      ok: true,
      pushed: anySecPushed,
      mode,
      conversationId: normalized.conversationId || null,
      switchedTo: switchRes.switchedTo || null,
      hasSecondaryWindow: true,
      secondarySessions,
      primary: {
        ok: true,
        pushed: false,
        mode: 'isolated-only',
        conversationId: normalized.conversationId || null,
        daemonPid: null,
        error: null,
      },
      secondary: secondarySessions,
      runVersion,
      runStartedAt,
      prompt: isolatedOut,
      task: savedTask,
    };
  }

  if (String(promptText || '').length > 0 && clipboardImpl && typeof clipboardImpl.writeText === 'function') {
    clipboardImpl.writeText(String(promptText || ''));
  }

  const prevPrimary = normalized.primarySession && typeof normalized.primarySession === 'object'
    ? normalized.primarySession
    : null;
  const primaryPromptHash = computePromptHash(promptText);
  const expectedEmailLower = normEmailLower(primaryPlan.expectedEmail);
  const prevPrimaryEmailLower = normEmailLower(prevPrimary && prevPrimary.email);
  const primaryPromptMatches = Boolean(
    prevPrimary &&
      typeof prevPrimary.promptHash === 'string' &&
      prevPrimary.promptHash === primaryPromptHash
  );
  const primaryAccountMatches = Boolean(
    prevPrimary &&
      (!primaryAccountKey || (prevPrimary.accountKey && prevPrimary.accountKey === primaryAccountKey)) &&
      (!expectedEmailLower || !prevPrimaryEmailLower || prevPrimaryEmailLower === expectedEmailLower)
  );
  const primaryConvMatches = Boolean(
    prevPrimary &&
      prevPrimary.conversationId &&
      (!normalized.conversationId || normalized.conversationId === prevPrimary.conversationId)
  );
  const skipPrimaryRetry = Boolean(
    retryPartialOnly &&
      prevPrimary &&
      prevPrimary.pushed === true &&
      primaryPromptMatches &&
      primaryAccountMatches &&
      primaryConvMatches
  );

  const requireAccountMatch = Boolean(switchRes.switched && primaryPlan.expectedEmail);
  const primaryPayload = {
    title: `Việc: ${normalized.title}`,
    model: primaryPlan.primaryModel,
    prompt: promptText,
    chatMode: normalized.chatMode,
    conversationId: normalized.conversationId,
    expectedEmail: primaryPlan.expectedEmail,
    requireAccountMatch,
    ...(daemonDir ? { daemonDir } : {}),
  };

  const primaryPromise = skipPrimaryRetry
    ? Promise.resolve({
        ok: true,
        mode: 'existing',
        conversationId: prevPrimary.conversationId,
        daemonPid: prevPrimary.daemonPid || null,
        skippedRetry: true,
      })
    : deps && deps.env !== undefined
    ? agImpl.dispatchPromptToChat(primaryPayload, env)
    : agImpl.dispatchPromptToChat(primaryPayload);

  const secondaryPromise = canRunSecondaryRpc
    ? Promise.all(secondaryDispatches.map((item) => dispatchSecondaryWindowItem(item, normalized, secondaryContext)))
    : Promise.resolve([]);

  const [primaryOutcome, secondarySessions] = await Promise.all([
    primaryPromise.then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error })
    ),
    secondaryPromise,
  ]);

  if (!primaryOutcome.ok) {
    const err = primaryOutcome.error;
    const rawErr = (err && err.message) || String(err || 'Không kết nối được Antigravity daemon');
    const safeErr = redactTextSafe(rawErr, statusImpl);
    const failedPrimarySession = {
      nickId: primaryPlan.primarySwarmNickId || null,
      accountKey: primaryAccountKey,
      email: primaryPlan.expectedEmail || null,
      daemonPid: null,
      conversationId: normalized.conversationId || null,
      promptHash: primaryPromptHash,
      dispatchedAt: null,
      pushed: false,
      error: safeErr,
    };
    const savedTask = persistTaskWithMetadata(storeImpl, {
      ...normalized,
      status: 'running',
      runVersion,
      runStartedAt,
      primarySession: failedPrimarySession,
      ...(secondarySessions.length ? { secondarySessions } : {}),
    });

    const anySecPushedOnPrimaryFail = secondarySessions.some((s) => s && s.pushed === true);
    if (err && (err.code === 'AG_ACCOUNT_MISMATCH' || err.code === 'AG_ACCOUNT_UNVERIFIED')) {
      if (!anySecPushedOnPrimaryFail) {
        throw err;
      }
    }

    emitStateEventSafe(eventBusImpl, 'task:progress', {
      taskId: savedTask.id,
      status: savedTask.status,
      runVersion,
      runStartedAt,
      primarySession: failedPrimarySession,
      secondarySessions,
    });

    const isAcctErr = Boolean(err && (err.code === 'AG_ACCOUNT_MISMATCH' || err.code === 'AG_ACCOUNT_UNVERIFIED'));
    const primarySummary = {
      ok: false,
      pushed: false,
      mode: isAcctErr ? 'account-mismatch' : 'clipboard',
      conversationId: normalized.conversationId || null,
      daemonPid: null,
      error: safeErr,
      ...(isAcctErr ? { errorCode: err.code } : {}),
    };
    return {
      ok: true,
      pushed: false,
      mode: isAcctErr && anySecPushedOnPrimaryFail ? 'partial-account-mismatch' : 'clipboard',
      conversationId: normalized.conversationId || null,
      switchedTo: switchRes.switchedTo || null,
      hasSecondaryWindow,
      primarySession: failedPrimarySession,
      secondarySessions,
      primary: primarySummary,
      secondary: secondarySessions,
      runVersion,
      runStartedAt,
      prompt: promptText,
      error: safeErr,
      ...(isAcctErr ? { errorCode: err.code } : {}),
      task: savedTask,
    };
  }

  const dispatchRes = primaryOutcome.value;
  const finalConvId = dispatchRes.conversationId || dispatchRes.id || normalized.conversationId || null;
  const targetDaemonPid = Number.isInteger(dispatchRes && dispatchRes.daemonPid) ? dispatchRes.daemonPid : 0;
  const primarySession = skipPrimaryRetry && prevPrimary
    ? {
        nickId: prevPrimary.nickId || primaryPlan.primarySwarmNickId || null,
        accountKey: prevPrimary.accountKey || primaryAccountKey,
        email: prevPrimary.email || primaryPlan.expectedEmail || null,
        daemonPid: prevPrimary.daemonPid || targetDaemonPid || null,
        conversationId: prevPrimary.conversationId || finalConvId,
        promptHash: prevPrimary.promptHash || primaryPromptHash,
        dispatchedAt: prevPrimary.dispatchedAt || runStartedAt,
        pushed: true,
        error: null,
      }
    : {
        nickId: primaryPlan.primarySwarmNickId || null,
        accountKey: primaryAccountKey,
        email: primaryPlan.expectedEmail || null,
        daemonPid: targetDaemonPid || null,
        conversationId: finalConvId,
        promptHash: primaryPromptHash,
        dispatchedAt: runStartedAt,
        pushed: true,
        error: null,
      };

  // Persist `normalized` (original stable nickIds), NEVER `dispatchTask` with dynamic `ag-default` alias!
  const savedTask = persistTaskWithMetadata(storeImpl, {
    ...normalized,
    status: 'running',
    conversationId: finalConvId,
    chatMode: finalConvId ? 'existing' : normalized.chatMode,
    runVersion,
    runStartedAt,
    primarySession,
    ...(secondarySessions.length ? { secondarySessions } : {}),
  });

  emitStateEventSafe(eventBusImpl, 'task:progress', {
    taskId: savedTask.id,
    status: savedTask.status,
    conversationId: finalConvId,
    runVersion,
    runStartedAt,
    primarySession,
    secondarySessions,
  });

  const shouldFocusAg = !isSelftest && !(rawInput && typeof rawInput === 'object' && rawInput.focusAgApp === false);
  if (shouldFocusAg && targetDaemonPid > 0 && typeof launcherImpl.bringAgToFront === 'function') {
    launcherImpl.bringAgToFront({ targetPid: targetDaemonPid });
  }

  const resolvedMode = dispatchRes.mode || (normalized.chatMode === 'existing' ? 'existing' : 'created');
  const primarySummary = {
    ok: true,
    pushed: true,
    mode: resolvedMode,
    conversationId: finalConvId,
    daemonPid: targetDaemonPid || null,
    error: null,
  };

  return {
    ok: true,
    pushed: true,
    mode: resolvedMode,
    conversationId: finalConvId,
    daemonPid: targetDaemonPid || null,
    switchedTo: switchRes.switchedTo || null,
    hasSecondaryWindow,
    primarySession,
    secondarySessions,
    primary: primarySummary,
    secondary: secondarySessions,
    runVersion,
    runStartedAt,
    prompt: promptText,
    task: savedTask,
  };
}

module.exports = {
  defaultAgConversationsDir,
  healTaskConversationPath,
  resolveGptConnectedFlag,
  autoSwitchCockpitNickForTask,
  dispatchChatCore,
};
