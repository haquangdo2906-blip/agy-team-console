'use strict';

const store = require('../lib/store');

function nickMatchesId(nick, nickId) {
  if (!nick || typeof nick !== 'object' || !nickId) return false;
  const target = String(nickId).trim();
  if (!target) return false;
  if (String(nick.id || '').trim() === target) return true;
  if (nick.accountKey && String(nick.accountKey).trim() === target) return true;
  if (Array.isArray(nick.aliasIds) && nick.aliasIds.some((al) => String(al || '').trim() === target)) {
    return true;
  }
  return false;
}

function findNick(nickCatalogOrMap, nickId) {
  if (!nickId || !nickCatalogOrMap) return null;
  const key = String(nickId).trim();
  if (!key) return null;
  if (nickCatalogOrMap instanceof Map) {
    if (nickCatalogOrMap.has(key)) return nickCatalogOrMap.get(key) || null;
    for (const n of nickCatalogOrMap.values()) {
      if (nickMatchesId(n, key)) return n;
    }
    return null;
  }
  if (Array.isArray(nickCatalogOrMap)) {
    const exact = nickCatalogOrMap.find((n) => n && String(n.id || '').trim() === key);
    if (exact) return exact;
    return nickCatalogOrMap.find((n) => nickMatchesId(n, key)) || null;
  }
  if (typeof nickCatalogOrMap === 'object') {
    if (Object.prototype.hasOwnProperty.call(nickCatalogOrMap, key)) return nickCatalogOrMap[key] || null;
    for (const n of Object.values(nickCatalogOrMap)) {
      if (nickMatchesId(n, key)) return n;
    }
    return null;
  }
  return null;
}

function buildNickLookupMap(nicks) {
  const m = new Map();
  const list = Array.isArray(nicks) ? nicks : [];
  for (const n of list) {
    if (n && n.id) m.set(String(n.id).trim(), n);
  }
  for (const n of list) {
    if (!n || typeof n !== 'object') continue;
    if (Array.isArray(n.aliasIds)) {
      for (const al of n.aliasIds) {
        const clean = typeof al === 'string' ? al.trim() : '';
        if (clean && !m.has(clean)) m.set(clean, n);
      }
    }
    if (typeof n.accountKey === 'string' && n.accountKey.trim() && !m.has(n.accountKey.trim())) {
      m.set(n.accountKey.trim(), n);
    }
  }
  return m;
}

function canonicalAgAccountKey(nick) {
  if (!nick || typeof nick !== 'object') return '';
  if (nick.cockpitAccountId && String(nick.cockpitAccountId).trim()) {
    return `ck:${String(nick.cockpitAccountId).trim()}`;
  }
  if (nick.accountKey && String(nick.accountKey).trim()) {
    return String(nick.accountKey).trim();
  }
  return `id:${String(nick.id || '').trim()}`;
}

function isAgOauthWindowNick(nick) {
  if (!nick || typeof nick !== 'object') return false;
  const mode = String(nick.authMode || '').trim();
  if (mode === 'ag-adc' || mode === 'codex-default' || mode === 'codex-home' || mode === 'ag-windows-user') {
    return false;
  }
  if (mode === 'ag-default' || mode === 'ag-profile') return true;
  if (nick.id && /^ag-ck-/i.test(String(nick.id))) return true;
  const prov = String(nick.provider || '').trim().toLowerCase();
  return prov === 'antigravity' || prov === 'gemini' || prov === 'claude';
}

function canUsePrimarySwarmWindow(nick, opts = {}) {
  if (!nick || typeof nick !== 'object') return false;
  if (nick.isCurrent === true) return true;
  if (String(nick.id || '').trim() === 'ag-default') return true;
  if (opts && opts.afterSwitch === true) return false;
  return Boolean(nick.canSwitchAndPin && nick.cockpitAccountId);
}

function planFromResolvedPairs(resolvedPairs = [], opts = {}) {
  const orderedOauthNicks = [];
  const distinctAgNickIds = new Set();
  const seenAccountKeys = new Set();
  for (const pair of Array.isArray(resolvedPairs) ? resolvedPairs : []) {
    const nick = pair && pair.nick ? pair.nick : null;
    if (!isAgOauthWindowNick(nick)) continue;
    const id = String(nick.id || '').trim();
    const acctKey = canonicalAgAccountKey(nick);
    if (!id || !acctKey || seenAccountKeys.has(acctKey)) continue;
    seenAccountKeys.add(acctKey);
    distinctAgNickIds.add(id);
    orderedOauthNicks.push(nick);
  }

  if (orderedOauthNicks.length === 0) {
    return { primarySwarmNickId: null, isolatedWindowNickIds: [], distinctAgNickIds };
  }

  const eligiblePrimary = orderedOauthNicks.filter((n) => canUsePrimarySwarmWindow(n, opts));
  const primaryNick =
    eligiblePrimary.find((n) => n.isCurrent === true) ||
    eligiblePrimary.find((n) => String(n.id).trim() === 'ag-default') ||
    eligiblePrimary[0] ||
    null;

  const primarySwarmNickId = primaryNick ? String(primaryNick.id).trim() : null;
  const isolatedWindowNickIds = orderedOauthNicks
    .map((n) => String(n.id).trim())
    .filter((id) => id !== primarySwarmNickId);

  return {
    primarySwarmNickId,
    isolatedWindowNickIds,
    distinctAgNickIds,
  };
}

function resolveTaskAgentPairs(task, nickCatalogOrMap = null) {
  const agents = Array.isArray(task)
    ? task
    : Array.isArray(task && task.agents)
    ? task.agents
    : [];
  const lookup =
    nickCatalogOrMap instanceof Map
      ? nickCatalogOrMap
      : Array.isArray(nickCatalogOrMap)
      ? buildNickLookupMap(nickCatalogOrMap)
      : nickCatalogOrMap;
  return agents.map((a) => ({
    agent: a,
    nick: a && a.nickId ? findNick(lookup, a.nickId) : null,
  }));
}

function planTaskAgExecution(task, nickCatalogOrMap = null, opts = {}) {
  const resolvedPairs = resolveTaskAgentPairs(task, nickCatalogOrMap);
  const plan = planFromResolvedPairs(resolvedPairs, opts);
  return {
    primarySwarmNickId: plan.primarySwarmNickId,
    isolatedWindowNickIds: plan.isolatedWindowNickIds,
  };
}

function resolveNickProfileDirHint(nick) {
  if (!nick || typeof nick !== 'object') return null;
  if (typeof nick.profileDir === 'string' && nick.profileDir.trim()) {
    return nick.profileDir.trim();
  }
  const mode = String(nick.authMode || '').trim();
  const id = typeof nick.id === 'string' ? nick.id.trim() : '';
  if (id && (mode === 'ag-profile' || mode === 'codex-home' || mode === 'ag-adc' || /^ag-ck-/i.test(id))) {
    try {
      return store.nickProfileDir(id);
    } catch {
      return null;
    }
  }
  return null;
}

function launchMechanismForNick(nickOrMode, context = {}) {
  const isObj = Boolean(nickOrMode && typeof nickOrMode === 'object');
  const authMode = isObj ? nickOrMode.authMode || 'ag-default' : String(nickOrMode || 'ag-default');
  if (authMode === 'codex-default') return 'codex_cli_default';
  if (authMode === 'codex-home') return 'codex_cli_isolated';
  if (authMode === 'ag-adc') return 'agy_adc_isolated';

  const ctx = context && typeof context === 'object' ? context : {};
  const nickId = isObj && nickOrMode.id ? String(nickOrMode.id).trim() : '';
  const isAgProfileOrCk = authMode === 'ag-profile' || /^ag-ck-/i.test(nickId);

  let activePlan = null;
  if (ctx.primarySwarmNickId !== undefined || Array.isArray(ctx.isolatedWindowNickIds)) {
    activePlan = {
      primarySwarmNickId: ctx.primarySwarmNickId || null,
      isolatedSet: new Set(Array.isArray(ctx.isolatedWindowNickIds) ? ctx.isolatedWindowNickIds : []),
    };
  } else if (Array.isArray(ctx.resolvedPairs)) {
    const built = planFromResolvedPairs(ctx.resolvedPairs);
    activePlan = {
      primarySwarmNickId: built.primarySwarmNickId,
      isolatedSet: new Set(built.isolatedWindowNickIds),
    };
  }

  if (activePlan) {
    if (nickId && activePlan.isolatedSet.has(nickId)) return 'ag_isolated_instance';
    if (nickId && activePlan.primarySwarmNickId && nickId === activePlan.primarySwarmNickId) {
      return 'swarm_worker';
    }
    if (isObj && isAgProfileOrCk && !canUsePrimarySwarmWindow(nickOrMode)) {
      return 'ag_isolated_instance';
    }
  }

  let distinctCount = null;
  if (ctx.distinctAgNickIds instanceof Set) {
    distinctCount = ctx.distinctAgNickIds.size;
  } else if (Array.isArray(ctx.distinctAgNickIds)) {
    distinctCount = new Set(ctx.distinctAgNickIds.filter(Boolean)).size;
  } else if (typeof ctx.distinctAgCount === 'number' && Number.isFinite(ctx.distinctAgCount)) {
    distinctCount = ctx.distinctAgCount;
  }

  if (distinctCount !== null) {
    if (isObj && isAgProfileOrCk && !canUsePrimarySwarmWindow(nickOrMode)) {
      return 'ag_isolated_instance';
    }
    if (distinctCount === 1) return 'swarm_worker';
    if (distinctCount >= 2) {
      const hasCurrentAg = Boolean(ctx.hasCurrentAg);
      if (isObj && nickOrMode.isCurrent === true) return 'swarm_worker';
      if (isObj && !hasCurrentAg && nickId === 'ag-default') return 'swarm_worker';
      if (isAgProfileOrCk) return 'ag_isolated_instance';
      return 'swarm_worker';
    }
  }

  if (isAgProfileOrCk) {
    if (isObj && canUsePrimarySwarmWindow(nickOrMode)) {
      return 'swarm_worker';
    }
    return 'ag_isolated_instance';
  }
  return 'swarm_worker';
}

function shouldPushTaskToPrimaryChat(task, nickCatalogOrMap = null, opts = {}) {
  const plan = planTaskAgExecution(task, nickCatalogOrMap, opts);
  if (plan.primarySwarmNickId) return true;
  const agents = Array.isArray(task && task.agents) ? task.agents : [];
  if (!agents.length) return false;
  const isolatedSet = new Set(Array.isArray(plan.isolatedWindowNickIds) ? plan.isolatedWindowNickIds : []);
  if (isolatedSet.size === 0) return true;
  const lookup =
    nickCatalogOrMap instanceof Map
      ? nickCatalogOrMap
      : Array.isArray(nickCatalogOrMap)
      ? buildNickLookupMap(nickCatalogOrMap)
      : nickCatalogOrMap;
  return agents.some((a) => {
    const rawId = a && typeof a.nickId === 'string' ? a.nickId.trim() : '';
    if (!rawId) return true;
    const resolved = findNick(lookup, rawId);
    const canonicalId = resolved && resolved.id ? String(resolved.id).trim() : rawId;
    return !isolatedSet.has(canonicalId);
  });
}

function pickPrimarySwarmModel(task, nickCatalogOrMap = null, opts = {}) {
  const lookup =
    nickCatalogOrMap instanceof Map
      ? nickCatalogOrMap
      : Array.isArray(nickCatalogOrMap)
      ? buildNickLookupMap(nickCatalogOrMap)
      : nickCatalogOrMap;
  const plan = planTaskAgExecution(task, lookup, opts);
  const isolatedSet = new Set(plan && Array.isArray(plan.isolatedWindowNickIds) ? plan.isolatedWindowNickIds : []);

  const isPrimarySwarmAgent = (agent) => {
    if (!agent || typeof agent !== 'object') return false;
    const rawNickId = typeof agent.nickId === 'string' ? agent.nickId.trim() : '';
    if (!rawNickId) return true;
    const nick = findNick(lookup, rawNickId);
    if (!nick) return rawNickId === 'ag-default';
    if (!isAgOauthWindowNick(nick)) return false;
    if (isolatedSet.has(String(nick.id || '').trim())) return false;
    if (plan && plan.primarySwarmNickId) return String(nick.id || '').trim() === plan.primarySwarmNickId;
    return false;
  };

  const nativeAgent = ((task && task.agents) || []).find(
    (a) =>
      isPrimarySwarmAgent(a) &&
      typeof a.model === 'string' &&
      a.model.trim() &&
      !a.model.toLowerCase().startsWith('byom/') &&
      !/^(?:gpt|o1|o3|o4|codex)/i.test(a.model.trim())
  );
  return (nativeAgent && nativeAgent.model.trim()) || 'gemini-4-hydrogen-high';
}

function cloneTaskForDispatch(task) {
  if (!task || typeof task !== 'object') return task;
  return {
    ...task,
    agents: Array.isArray(task.agents) ? task.agents.map((a) => (a && typeof a === 'object' ? { ...a } : a)) : [],
  };
}

module.exports = {
  nickMatchesId,
  findNick,
  buildNickLookupMap,
  canonicalAgAccountKey,
  isAgOauthWindowNick,
  canUsePrimarySwarmWindow,
  planFromResolvedPairs,
  resolveTaskAgentPairs,
  planTaskAgExecution,
  resolveNickProfileDirHint,
  launchMechanismForNick,
  shouldPushTaskToPrimaryChat,
  pickPrimarySwarmModel,
  cloneTaskForDispatch,
};
