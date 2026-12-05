'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const atomicStore = require('../core/atomic-store');
const schema = require('../core/schema');

const DATA_DIR = process.env.AGY_TEAM_DATA || path.join(os.homedir(), '.agy-team');
const FILES = {
  tasks: path.join(DATA_DIR, 'tasks.json'),
  models: path.join(DATA_DIR, 'models.json'),
  nicks: path.join(DATA_DIR, 'nicks.json'),
};

const {
  STATUSES,
  NAME_RE,
  NICK_PROVIDERS,
  NICK_AUTH_MODES,
  NICK_ID_RE,
  MAX_AGENTS,
  MAX_TASK_TITLE_LEN,
  MAX_TASK_PROJECT_LEN,
  MAX_TASK_GOAL_LEN,
  MAX_AGENT_MISSION_LEN,
  MAX_AGENT_MODEL_LEN,
  MAX_NICK_ID_LEN,
  MAX_CONV_ID_LEN,
  clampText,
  sanitizeTaskFromRenderer,
  sanitizeEmail,
  sanitizeNickname,
  uniqueAgentNames,
  normalizeProvider,
  providerOf,
  parsePercent,
  normalizePlanTier,
  isBlockedModelEntry,
  sanitizeModelsList,
  isBlockedNickEntry,
  sanitizeNicksList,
  isSafeTaskProjectDir,
  isSubPath,
  verifySafeNickPath,
} = schema;

function ensureDir(dir = DATA_DIR) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJson(file, fallback) {
  return atomicStore.readJson(file, fallback);
}

function writeJson(file, data) {
  ensureDir();
  atomicStore.writeJson(file, data);
}

function writeJsonAsync(file, data) {
  ensureDir();
  return atomicStore.writeJsonAsync(file, data);
}

/* ---------- models ---------- */

function loadModels() {
  const json = readJson(FILES.models, null);
  if (!json) return { path: FILES.models, capturedAt: null, models: [] };
  const cleanRaw = sanitizeModelsList(json.models || []);
  return {
    path: FILES.models,
    capturedAt: json.capturedAt || null,
    models: cleanRaw.map((m) => ({
      id: m.id,
      displayName: m.displayName || m.id,
      provider: providerOf(m.id),
      quotaRemaining: m.quotaRemaining ?? null,
      quotaPercent: parsePercent(m.quotaRemaining),
      quotaResets: m.quotaResets || null,
      weeklyRemaining: m.weeklyRemaining ?? null,
      weeklyPercent: parsePercent(m.weeklyRemaining),
      weeklyResets: m.weeklyResets || null,
    })),
  };
}

/**
 * Only models that can take work right now: quota > 0 (or unknown) and, for GPT · Codex,
 * at least one connected GPT · Codex session when `gptConnected` is checked.
 */
function availableModels(models, { gptConnected = true } = {}) {
  return sanitizeModelsList(models).filter((m) => {
    if (m.quotaPercent !== null && m.quotaPercent !== undefined && m.quotaPercent <= 0) return false;
    if (m.weeklyPercent != null && m.weeklyPercent <= 0) return false;
    const prov = m.provider || providerOf(m.id);
    if (prov === 'gpt' && !gptConnected) return false;
    return true;
  });
}

/* ---------- multi-nick profiles ---------- */

function nickProfileDir(nickId) {
  const id = typeof nickId === 'string' ? nickId.trim() : '';
  if (!NICK_ID_RE.test(id)) {
    throw new Error(`Nick ID không hợp lệ: ${nickId}`);
  }
  const dir = path.join(DATA_DIR, 'nicks', id);
  const resolvedData = path.resolve(DATA_DIR);
  const resolvedNicksRoot = path.resolve(DATA_DIR, 'nicks');
  const resolvedDir = path.resolve(dir);
  if (!isSubPath(resolvedData, resolvedDir) || !isSubPath(resolvedNicksRoot, resolvedDir)) {
    throw new Error('Đường dẫn profile nick nằm ngoài DATA_DIR');
  }
  verifySafeNickPath(resolvedNicksRoot, resolvedDir);
  return dir;
}

function validateProfileDirInsideNicks(dirPath) {
  const resolvedNicksRoot = path.resolve(DATA_DIR, 'nicks');
  verifySafeNickPath(resolvedNicksRoot, String(dirPath));
  return String(dirPath).trim();
}

function generateNickId(prefix = 'nick') {
  const cleanPrefix = String(prefix || 'nick')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+/g, '-')
    .slice(0, 20) || 'nick';
  const suffix = `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 6)}`;
  return `${cleanPrefix}-${suffix}`.slice(0, 40);
}

function inferNickProvider(nick, authMode) {
  if (authMode === 'codex-home' || authMode === 'codex-default') return 'gpt';
  if (authMode === 'ag-profile' || authMode === 'ag-default' || authMode === 'ag-adc') return 'antigravity';
  const explicit = nick ? normalizeProvider(nick.provider) : '';
  if (explicit && NICK_PROVIDERS.includes(explicit)) return explicit;
  const hint = `${(nick && nick.defaultModel) || ''} ${((nick && nick.modelIds) || []).join(' ')}`.toLowerCase();
  if (hint.includes('gpt') || hint.includes('codex') || hint.includes('openai')) return 'gpt';
  if (hint.includes('claude') || hint.includes('anthropic') || hint.includes('opus') || hint.includes('sonnet')) return 'claude';
  return 'antigravity';
}

function normalizeNick(nick, { allowAutoId = true } = {}) {
  const src = nick && typeof nick === 'object' ? nick : {};
  let id = src.id != null ? String(src.id).trim().toLowerCase() : '';
  if (id) {
    if (!NICK_ID_RE.test(id)) {
      throw new Error(`Nick ID không hợp lệ: ${src.id}`);
    }
  } else if (allowAutoId) {
    id = generateNickId(src.authMode || src.label || 'nick');
  } else {
    throw new Error('Thiếu Nick ID');
  }

  let authMode = src.authMode != null && String(src.authMode).trim() !== '' ? String(src.authMode).trim() : 'codex-home';
  if (authMode === 'default') authMode = 'ag-default';
  if (!NICK_AUTH_MODES.includes(authMode)) {
    throw new Error(`Chế độ xác thực nick không hợp lệ: ${authMode}`);
  }
  if (isBlockedNickEntry({ ...src, id, authMode })) {
    throw new Error(`Hồ sơ nick đã ngừng hỗ trợ hoặc bị chặn: ${src.label || id}`);
  }

  const provider = inferNickProvider(src, authMode);
  const label = String(src.label || id).trim() || id;

  let profileDir = null;
  if (authMode === 'codex-home' || authMode === 'ag-adc' || authMode === 'ag-profile') {
    if (src.profileDir != null && String(src.profileDir).trim() !== '') {
      profileDir = validateProfileDirInsideNicks(src.profileDir);
    } else {
      profileDir = nickProfileDir(id);
    }
  } else if (src.profileDir != null && String(src.profileDir).trim() !== '') {
    profileDir = String(src.profileDir).trim();
  }

  let modelIds = [];
  if (Array.isArray(src.modelIds)) {
    modelIds = src.modelIds
      .map((m) => String(m || '').trim())
      .filter((m) => Boolean(m) && !isBlockedModelEntry(m));
  } else if (src.defaultModel != null && String(src.defaultModel).trim() !== '') {
    const dm = String(src.defaultModel).trim();
    if (!isBlockedModelEntry(dm)) {
      modelIds = [dm];
    }
  }

  const now = new Date().toISOString();
  return {
    id,
    label,
    provider,
    authMode,
    profileDir,
    gcpProject: src.gcpProject != null && String(src.gcpProject).trim() !== '' ? String(src.gcpProject).trim() : null,
    modelIds,
    email: sanitizeEmail(src.email),
    createdAt: src.createdAt || now,
    updatedAt: now,
  };
}

function loadNicks() {
  const json = readJson(FILES.nicks, { nicks: [] });
  const rawList = Array.isArray(json) ? json : Array.isArray(json && json.nicks) ? json.nicks : [];
  const preCleaned = sanitizeNicksList(rawList);
  const out = [];
  for (const item of preCleaned) {
    try {
      const normalized = normalizeNick(item, { allowAutoId: false });
      normalized.updatedAt = (item && item.updatedAt) || normalized.createdAt;
      out.push(normalized);
    } catch {
      // skip malformed or legacy unsupported entries
    }
  }
  return sanitizeNicksList(out);
}

function saveNicks(nicks) {
  const preCleaned = sanitizeNicksList(Array.isArray(nicks) ? nicks : []);
  const clean = preCleaned.map((n) => {
    const normalized = normalizeNick(n, { allowAutoId: true });
    if (n && n.updatedAt) normalized.updatedAt = n.updatedAt;
    return normalized;
  });
  writeJson(FILES.nicks, { version: 2, nicks: clean });
  return clean;
}

function upsertNick(nick) {
  const nicks = loadNicks();
  const incomingId = nick && nick.id != null && String(nick.id).trim() !== '' ? String(nick.id).trim().toLowerCase() : null;
  const existingIdx = incomingId ? nicks.findIndex((x) => x.id === incomingId) : -1;
  const existing = existingIdx >= 0 ? nicks[existingIdx] : null;
  const normalized = normalizeNick(
    {
      ...(existing || {}),
      ...(nick || {}),
      createdAt: (nick && nick.createdAt) || (existing && existing.createdAt) || undefined,
    },
    { allowAutoId: true }
  );
  if (existingIdx >= 0) nicks[existingIdx] = normalized;
  else nicks.push(normalized);
  saveNicks(nicks);
  return normalized;
}

function deleteNick(id) {
  const cleanId = String(id || '').trim();
  if (cleanId === 'ag-default' || cleanId === 'codex-default') {
    throw new Error(`Không thể xoá nick mặc định ${cleanId}.`);
  }
  saveNicks(loadNicks().filter((n) => n.id !== cleanId));
  return true;
}

function filterQuotaAvailableModels(models) {
  return sanitizeModelsList(models)
    .map((m) => ({
      ...m,
      provider: m.provider || providerOf(m.id),
      quotaPercent: m.quotaPercent !== undefined ? m.quotaPercent : parsePercent(m.quotaRemaining),
      weeklyPercent: m.weeklyPercent !== undefined ? m.weeklyPercent : parsePercent(m.weeklyRemaining),
    }))
    .filter((m) => {
      if (m.quotaPercent !== null && m.quotaPercent <= 0) return false;
      if (m.weeklyPercent != null && m.weeklyPercent <= 0) return false;
      return true;
    });
}

function availableNickModels(catalogNicks) {
  const list =
    catalogNicks instanceof Map
      ? [...catalogNicks.values()]
      : Array.isArray(catalogNicks)
      ? catalogNicks
      : [];
  return sanitizeNicksList(list)
    .filter((n) => {
      const canDispatch = Boolean((n.loggedIn && n.canPin) || n.canSwitchAndPin || n.canAutoSeedWindow);
      return Boolean(
        canDispatch &&
          !n.disabled &&
          n.readyState !== 'needs_verification' &&
          n.readyState !== 'exhausted' &&
          n.readyState !== 'offline'
      );
    })
    .map((n) => {
      const baseModels = Array.isArray(n.models) ? n.models : Array.isArray(n.availableModels) ? n.availableModels : [];
      const filtered = filterQuotaAvailableModels(baseModels);
      const readyState = n.readyState || (filtered.length > 0 || baseModels.length === 0 ? 'ready' : 'exhausted');
      const canDispatch = Boolean((n.loggedIn && n.canPin) || n.canSwitchAndPin || n.canAutoSeedWindow);
      const isReady = n.isReady !== undefined ? Boolean(n.isReady) : Boolean(readyState === 'ready' && canDispatch);
      let profileDir = n.profileDir || null;
      if (
        !profileDir &&
        n.id &&
        (n.authMode === 'ag-profile' || n.authMode === 'codex-home' || n.authMode === 'ag-adc' || /^ag-ck-/i.test(String(n.id)))
      ) {
        try {
          profileDir = nickProfileDir(n.id);
        } catch {
          profileDir = null;
        }
      }
      const readyQuotaPct =
        typeof n.readyQuotaPct === 'number' && Number.isFinite(n.readyQuotaPct)
          ? Math.max(0, Math.min(100, Math.round(n.readyQuotaPct)))
          : 0;
      return {
        ...n,
        provider: normalizeProvider(n.provider) || n.provider || 'antigravity',
        profileDir,
        email: sanitizeEmail(n.email),
        planTier: n.planTier || null,
        readyState,
        isReady,
        isCurrent: Boolean(n.isCurrent),
        canActivate: Boolean(n.canActivate),
        canSwitchAndPin: Boolean(n.canSwitchAndPin),
        canAutoSeedWindow: Boolean(n.canAutoSeedWindow),
        readyQuotaPct,
        quotaGrid: Array.isArray(n.quotaGrid) ? n.quotaGrid : null,
        models: filtered,
        availableModels: filtered,
      };
    });
}

/* ---------- tasks ---------- */

function newId() {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function agentName(provider, index) {
  return `${provider}-${index + 1}`.slice(0, 24);
}

function normalizeAgent(a, i) {
  const src = a && typeof a === 'object' ? a : {};
  const model = clampText(src.model || '', MAX_AGENT_MODEL_LEN);
  const provider = providerOf(model);
  let name = String(src.name || '').trim().toLowerCase();
  if (!NAME_RE.test(name)) name = agentName(provider, i);
  const rawNick = src.nickId != null ? clampText(src.nickId, MAX_NICK_ID_LEN) : '';
  return {
    name,
    model,
    mission: clampText(src.mission || '', MAX_AGENT_MISSION_LEN),
    nickId: rawNick ? rawNick : null,
  };
}

function normalizeTask(t) {
  const src = t && typeof t === 'object' ? t : {};
  const rawAgents = Array.isArray(src.agents) ? src.agents.slice(0, MAX_AGENTS) : [];
  const agents = uniqueAgentNames(rawAgents.map(normalizeAgent));
  const conversationId = src.conversationId ? clampText(src.conversationId, MAX_CONV_ID_LEN) || null : null;
  const chatMode = src.chatMode === 'new' ? 'new' : src.chatMode === 'existing' || Boolean(conversationId) ? 'existing' : 'new';
  const out = {
    id: src.id ? clampText(src.id, 64) : newId(),
    title: clampText(src.title || '', MAX_TASK_TITLE_LEN),
    project: clampText(src.project || '', MAX_TASK_PROJECT_LEN),
    goal: clampText(src.goal || '', MAX_TASK_GOAL_LEN),
    agents,
    codexReview: src.codexReview !== false,
    status: STATUSES.includes(src.status) ? src.status : 'todo',
    conversationId: chatMode === 'new' && src.chatMode === 'new' ? null : conversationId,
    chatMode,
    createdAt: src.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  if (Array.isArray(src.secondarySessions)) {
    out.secondarySessions = src.secondarySessions;
  }
  if (src.primarySession && typeof src.primarySession === 'object' && !Array.isArray(src.primarySession)) {
    out.primarySession = src.primarySession;
  }
  if (typeof src.runVersion === 'number' && Number.isFinite(src.runVersion)) {
    out.runVersion = src.runVersion;
  }
  if (typeof src.runStartedAt === 'string' && src.runStartedAt.trim()) {
    out.runStartedAt = src.runStartedAt.trim();
  }
  return out;
}

function toNickMap(nickCatalog) {
  if (!nickCatalog) return null;
  const registerNickAliases = (m, n) => {
    if (!n || typeof n !== 'object') return;
    if (n.accountKey && typeof n.accountKey === 'string') {
      const ak = n.accountKey.trim();
      if (ak && !m.has(ak)) m.set(ak, n);
    }
    if (Array.isArray(n.aliasIds)) {
      for (const al of n.aliasIds) {
        const clean = typeof al === 'string' ? al.trim() : '';
        if (clean && !m.has(clean)) m.set(clean, n);
      }
    }
  };
  if (nickCatalog instanceof Map) {
    const m = new Map(nickCatalog);
    for (const n of nickCatalog.values()) registerNickAliases(m, n);
    return m;
  }
  if (Array.isArray(nickCatalog)) {
    const m = new Map();
    for (const n of nickCatalog) {
      if (n && n.id) m.set(n.id, n);
    }
    for (const n of nickCatalog) registerNickAliases(m, n);
    return m;
  }
  if (typeof nickCatalog === 'object') {
    const m = new Map(Object.entries(nickCatalog));
    for (const n of Object.values(nickCatalog)) registerNickAliases(m, n);
    return m;
  }
  return null;
}

function isAntigravityNick(nick) {
  if (!nick || typeof nick !== 'object') return false;
  const mode = String(nick.authMode || '').trim();
  if (mode === 'ag-adc' || mode === 'codex-default' || mode === 'codex-home' || mode === 'ag-windows-user') {
    return false;
  }
  if (mode === 'ag-default' || mode === 'ag-profile') {
    return true;
  }
  if (nick.id && /^ag-ck-/i.test(String(nick.id))) return true;
  const prov = normalizeProvider(nick.provider);
  return prov === 'antigravity' || prov === 'claude';
}

function inspectTaskAgNicks(taskOrAgents, nickCatalog = null) {
  const agents = Array.isArray(taskOrAgents)
    ? taskOrAgents
    : Array.isArray(taskOrAgents && taskOrAgents.agents)
    ? taskOrAgents.agents
    : [];
  const nickMap = toNickMap(nickCatalog);
  const distinctAgNickIds = new Set();
  const seenAcctKeys = new Set();
  const orderedOauthNicks = [];
  let hasCurrentAg = false;
  for (const a of agents) {
    if (!a || !a.nickId) continue;
    const nick = nickMap ? nickMap.get(a.nickId) : null;
    if (nick) {
      if (!isAntigravityNick(nick)) continue;
      const id = String(nick.id);
      const acctKey = nick.cockpitAccountId ? `ck:${String(nick.cockpitAccountId).trim()}` : `id:${id}`;
      if (!seenAcctKeys.has(acctKey)) {
        seenAcctKeys.add(acctKey);
        distinctAgNickIds.add(id);
        orderedOauthNicks.push(nick);
      }
      if (nick.isCurrent === true) hasCurrentAg = true;
    } else if (a.nickId === 'ag-default' || /^ag-ck-/i.test(String(a.nickId))) {
      const id = String(a.nickId);
      const acctKey = `id:${id}`;
      if (!seenAcctKeys.has(acctKey)) {
        seenAcctKeys.add(acctKey);
        distinctAgNickIds.add(id);
        orderedOauthNicks.push({ id, isCurrent: id === 'ag-default' });
      }
      if (id === 'ag-default') hasCurrentAg = true;
    }
  }
  const eligiblePrimary = orderedOauthNicks.filter((n) =>
    Boolean(n && (n.isCurrent === true || String(n.id) === 'ag-default' || (n.canSwitchAndPin && n.cockpitAccountId)))
  );
  const primaryNick =
    eligiblePrimary.find((n) => n.isCurrent === true) ||
    eligiblePrimary.find((n) => String(n.id) === 'ag-default') ||
    eligiblePrimary[0] ||
    null;
  const primarySwarmNickId = primaryNick ? String(primaryNick.id) : null;
  const isolatedWindowNickIds = orderedOauthNicks
    .map((n) => String(n.id))
    .filter((id) => id !== primarySwarmNickId);
  return {
    distinctAgNickIds,
    hasCurrentAg,
    primarySwarmNickId,
    isolatedWindowNickIds,
    hasSecondaryAgWindow: isolatedWindowNickIds.length > 0,
  };
}

function validateTask(t, availableIds = null, nickCatalog = null) {
  const errors = [];
  if (!t.title) errors.push('Đặt tên cho việc.');
  if (!t.project) {
    errors.push('Chọn thư mục app / project.');
  } else if (!isSafeTaskProjectDir(t.project, { mustExist: false })) {
    errors.push('Đường dẫn project không hợp lệ.');
  } else if (!fs.existsSync(t.project)) {
    errors.push('Thư mục project không tồn tại.');
  } else {
    try {
      if (!fs.statSync(t.project).isDirectory()) {
        errors.push('Đường dẫn project phải là thư mục.');
      }
    } catch {
      errors.push('Thư mục project không tồn tại.');
    }
  }

  const agents = Array.isArray(t.agents) ? t.agents : [];
  if (!agents.length) errors.push('Thêm ít nhất 1 agent.');
  else if (agents.length > MAX_AGENTS) errors.push(`Tối đa ${MAX_AGENTS} agent trong một việc.`);

  const nickMap = toNickMap(nickCatalog);
  const agCtx = inspectTaskAgNicks(agents, nickMap);
  const isolatedNickIdSet = new Set(agCtx.isolatedWindowNickIds || []);
  const hasAnyNickId = agents.some((a) => Boolean(a && a.nickId));
  const useNickValidation = nickMap !== null || hasAnyNickId;
  const seenProfileDirOwners = new Map();

  agents.forEach((a, i) => {
    if (!useNickValidation) {
      if (!a.model) errors.push(`Agent ${i + 1}: chưa chọn model.`);
      else if (availableIds && !availableIds.has(a.model)) errors.push(`Agent ${i + 1}: ${a.model} đang hết lượt hoặc chưa đăng nhập.`);
      if (!a.mission) errors.push(`Agent ${i + 1}: chưa ghi nhiệm vụ.`);
      return;
    }

    if (!a.nickId) {
      if (nickMap !== null) {
        errors.push(`Agent ${i + 1}: chưa chọn nick.`);
      } else if (a.model && availableIds && !availableIds.has(a.model)) {
        errors.push(`Agent ${i + 1}: ${a.model} đang hết lượt hoặc chưa đăng nhập.`);
      }
      if (!a.model) errors.push(`Agent ${i + 1}: chưa chọn model.`);
      if (!a.mission) errors.push(`Agent ${i + 1}: chưa ghi nhiệm vụ.`);
      return;
    }

    const nick = nickMap ? nickMap.get(a.nickId) : null;
    if (!nick) {
      errors.push(`Agent ${i + 1}: nick "${a.nickId}" không tồn tại.`);
      if (!a.model) errors.push(`Agent ${i + 1}: chưa chọn model.`);
    } else {
      if (
        nick.profileDir &&
        typeof nick.profileDir === 'string' &&
        nick.profileDir.trim() &&
        (nick.authMode === 'ag-profile' || nick.authMode === 'codex-home' || nick.authMode === 'ag-adc')
      ) {
        const normProf =
          process.platform === 'win32'
            ? path.resolve(nick.profileDir.trim()).toLowerCase()
            : path.resolve(nick.profileDir.trim());
        const prevOwner = seenProfileDirOwners.get(normProf);
        if (prevOwner && prevOwner !== nick.id) {
          errors.push(`Agent ${i + 1}: nick "${nick.label}" trùng thư mục profile cô lập với nick "${prevOwner}".`);
        } else {
          seenProfileDirOwners.set(normProf, nick.id);
        }
      }

      const isPlannedSecondaryWindow = Boolean(isAntigravityNick(nick) && isolatedNickIdSet.has(String(nick.id)));
      const hasAutoSeed = Boolean(
        nick.canAutoSeedWindow === true &&
          !nick.emailMismatch &&
          !nick.dupProfile &&
          !nick.disabled &&
          nick.readyState !== 'needs_verification' &&
          nick.readyState !== 'exhausted' &&
          nick.readyState !== 'offline'
      );
      const canDispatchNick = isPlannedSecondaryWindow
        ? Boolean((nick.loggedIn && nick.canPin) || hasAutoSeed)
        : Boolean((nick.loggedIn && nick.canPin) || nick.canSwitchAndPin);

      if (nick.readyState === 'needs_verification') {
        errors.push(`Agent ${i + 1}: nick "${nick.email || nick.label}" cần xác minh web trước khi dùng.`);
        if (!a.model) errors.push(`Agent ${i + 1}: chưa chọn model.`);
      } else if (nick.readyState === 'exhausted') {
        errors.push(`Agent ${i + 1}: nick "${nick.email || nick.label}" đã hết lượt khả dụng.`);
        if (!a.model) errors.push(`Agent ${i + 1}: chưa chọn model.`);
      } else if (nick.disabled) {
        errors.push(`Agent ${i + 1}: nick "${nick.email || nick.label}" đang bị vô hiệu hoá trong Cockpit Tools.`);
        if (!a.model) errors.push(`Agent ${i + 1}: chưa chọn model.`);
      } else if (nick.emailMismatch) {
        errors.push(
          `Agent ${i + 1}: nick "${nick.email || nick.label}" đang lệch email trong hồ sơ riêng (${nick.pinReason || 'email mismatch'}).`
        );
        if (!a.model) errors.push(`Agent ${i + 1}: chưa chọn model.`);
      } else if (isPlannedSecondaryWindow && !canDispatchNick) {
        const detail =
          (nick.loggedIn || nick.emailMismatch) && nick.pinReason
            ? nick.pinReason
            : 'bấm Mở cửa sổ để đăng nhập đúng tài khoản trước khi ghép song song';
        errors.push(
          `Agent ${i + 1}: nick "${nick.email || nick.label}" được xếp vào cửa sổ phụ nhưng hồ sơ riêng chưa sẵn sàng (${detail}).`
        );
        if (!a.model) errors.push(`Agent ${i + 1}: chưa chọn model.`);
      } else if (!nick.loggedIn && !nick.canSwitchAndPin && !hasAutoSeed) {
        errors.push(`Agent ${i + 1}: nick "${nick.label}" chưa đăng nhập.`);
        if (!a.model) errors.push(`Agent ${i + 1}: chưa chọn model.`);
      } else if (!canDispatchNick) {
        errors.push(`Agent ${i + 1}: không thể ghim nick "${nick.label}" (${nick.pinReason || 'backend không xác nhận cô lập được'}).`);
        if (!a.model) errors.push(`Agent ${i + 1}: chưa chọn model.`);
      } else if (!a.model) {
        errors.push(`Agent ${i + 1}: chưa chọn model.`);
      } else {
        const rawAvail = Array.isArray(nick.availableModels)
          ? nick.availableModels
          : filterQuotaAvailableModels(nick.models || []);
        const availSet = new Set(rawAvail.map((m) => (typeof m === 'string' ? m : m && m.id)).filter(Boolean));
        if (!availSet.has(a.model)) {
          errors.push(`Agent ${i + 1}: model ${a.model} không khả dụng hoặc đã hết lượt trên nick "${nick.label}".`);
        }
      }
    }

    if (!a.mission) errors.push(`Agent ${i + 1}: chưa ghi nhiệm vụ.`);
  });

  return {
    ok: errors.length === 0,
    errors,
    distinctAgCount: agCtx.distinctAgNickIds.size,
    hasSecondaryAgWindow: agCtx.hasSecondaryAgWindow,
  };
}

function loadTasks() {
  const json = readJson(FILES.tasks, { tasks: [] });
  return (json.tasks || []).map((t) => ({ ...normalizeTask(t), updatedAt: t.updatedAt || null }));
}

function saveTasks(tasks) {
  writeJson(FILES.tasks, { version: 2, tasks });
  return tasks;
}

function upsertTask(task) {
  const tasks = loadTasks();
  const t = normalizeTask(task);
  const i = tasks.findIndex((x) => x.id === t.id);
  if (i >= 0) tasks[i] = t;
  else tasks.unshift(t);
  saveTasks(tasks);
  return t;
}

function deleteTask(id) {
  saveTasks(loadTasks().filter((t) => t.id !== id));
  return true;
}

module.exports = {
  DATA_DIR,
  FILES,
  STATUSES,
  NAME_RE,
  NICK_PROVIDERS,
  NICK_AUTH_MODES,
  NICK_ID_RE,
  MAX_AGENTS,
  MAX_TASK_TITLE_LEN,
  MAX_TASK_PROJECT_LEN,
  MAX_TASK_GOAL_LEN,
  MAX_AGENT_MISSION_LEN,
  sanitizeTaskFromRenderer,
  sanitizeNickname,
  uniqueAgentNames,
  normalizeProvider,
  providerOf,
  parsePercent,
  normalizePlanTier,
  sanitizeModelsList,
  sanitizeNicksList,
  isSafeTaskProjectDir,
  loadModels,
  availableModels,
  verifySafeNickPath,
  nickProfileDir,
  normalizeNick,
  loadNicks,
  saveNicks,
  upsertNick,
  deleteNick,
  availableNickModels,
  isAntigravityNick,
  inspectTaskAgNicks,
  normalizeTask,
  validateTask,
  loadTasks,
  saveTasks,
  upsertTask,
  deleteTask,
  readJson,
  writeJson,
  writeJsonAsync,
};
