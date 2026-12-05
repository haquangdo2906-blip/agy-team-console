'use strict';

const fs = require('node:fs');
const path = require('node:path');

const STATUSES = ['todo', 'running', 'done'];
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const NICK_PROVIDERS = ['antigravity', 'gpt', 'claude'];
const NICK_AUTH_MODES = ['ag-default', 'ag-profile', 'ag-adc', 'codex-default', 'codex-home', 'ag-windows-user'];
const NICK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const ACCOUNT_ID_RE = /^[A-Za-z0-9._:@-]{1,128}$/;

const MAX_AGENTS = 16;
const MAX_TASK_TITLE_LEN = 200;
const MAX_TASK_PROJECT_LEN = 512;
const MAX_TASK_GOAL_LEN = 4000;
const MAX_AGENT_MISSION_LEN = 4000;
const MAX_AGENT_MODEL_LEN = 128;
const MAX_NICK_ID_LEN = 64;
const MAX_CONV_ID_LEN = 128;
const MAIN_MANAGED_TASK_FIELDS = Object.freeze([
  'secondarySessions',
  'primarySession',
  'runVersion',
  'runStartedAt',
]);

const BLOCKED_BRAND_RE = /bdv?devlab/i;
const BLOCKED_NICK_IDS = new Set(['bddevlab', 'bdvdevlab', 'chatgpt1', 'gpt-5812f5', '5812f5']);
const BLOCKED_NICK_LABELS_RE = /\bbddevlab\b|\bbdvdevlab\b|\bchatgpt\s*1\b|^nick\s+chatgpt\s*1$|^nick\s+api\s*\(byom\)$/i;
const COCKPIT_BUCKET_METRICS = new Set([
  'gemini-5h',
  'gemini-weekly',
  '3p-5h',
  '3p-weekly',
  'claude-5h',
  'claude-weekly',
]);

function sanitizeEmail(raw) {
  if (raw == null) return null;
  const cleaned = String(raw).trim().replace(/[\r\n\t<>'"`\\]/g, '');
  return cleaned ? cleaned : null;
}

/**
 * Sanitize an agent or nick slug to match `[a-z0-9][a-z0-9_-]{0,23}`.
 */
function sanitizeNickname(raw, fallback = 'agent') {
  const cleanFallback = NAME_RE.test(String(fallback || '').trim().toLowerCase())
    ? String(fallback).trim().toLowerCase()
    : 'agent';
  if (raw == null) return cleanFallback;
  let s = String(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+/g, '-')
    .replace(/-+$/, '')
    .slice(0, 24)
    .replace(/-+$/, '');
  if (!s || !NAME_RE.test(s)) return cleanFallback;
  return s;
}

/**
 * Ensure unique agent names while preserving `-2` / `-N` suffixes within the 24-char limit.
 */
function uniqueAgentNames(agents) {
  const list = Array.isArray(agents) ? agents : [];
  const seen = new Map();
  return list.map((a) => {
    const rawName = a && typeof a === 'object' ? a.name : String(a || '');
    const base = NAME_RE.test(String(rawName || '').trim().toLowerCase())
      ? String(rawName).trim().toLowerCase()
      : sanitizeNickname(rawName);
    let name = base;
    if (seen.has(name)) {
      let n = seen.get(name) + 1;
      let suffix = `-${n}`;
      let candidate = `${base.slice(0, 24 - suffix.length)}${suffix}`;
      while (seen.has(candidate)) {
        n++;
        suffix = `-${n}`;
        candidate = `${base.slice(0, 24 - suffix.length)}${suffix}`;
      }
      seen.set(base, n);
      name = candidate;
    }
    seen.set(name, seen.get(name) || 1);
    return a && typeof a === 'object' ? { ...a, name } : name;
  });
}

function normalizeProvider(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'byom' || BLOCKED_NICK_IDS.has(s) || BLOCKED_BRAND_RE.test(s) || /^byom[-/]/i.test(s)) {
    return '';
  }
  if (s === 'gpt' || s === 'codex' || s === 'chatgpt' || s === 'openai' || s === 'gpt-codex') {
    return 'gpt';
  }
  if (s === 'claude' || s === 'anthropic') return 'claude';
  if (s === 'antigravity' || s === 'gemini' || s === 'google') return 'antigravity';
  return '';
}

function providerOf(id) {
  const s = String(id || '').trim().toLowerCase();
  if (
    s.includes('gpt') ||
    s.includes('codex') ||
    /(?:^|\/)(?:o1|o3|o4)(?:$|[-._]|pro|mini|preview)/.test(s)
  ) {
    return 'gpt';
  }
  if (s.includes('gemini') || s.includes('orchestrator')) return 'gemini';
  if (s.includes('claude') || s.includes('opus') || s.includes('sonnet')) return 'claude';
  return 'other';
}

function parsePercent(v) {
  if (v == null) return null;
  const n = parseFloat(String(v).replace('%', ''));
  return Number.isFinite(n) ? n : null;
}

function normalizePlanTier(raw, fallback = null) {
  if (raw == null) return fallback;
  const s = String(raw).trim();
  if (!s) return fallback;
  if (/g1-ultra-tier|ultra/i.test(s)) return 'ULTRA';
  if (/plus/i.test(s)) return 'PLUS';
  if (/g1-pro-tier|team|business|enterprise|standard-tier|pro/i.test(s)) return 'PRO';
  if (/free-tier|free/i.test(s)) return 'FREE';
  if (/^api$/i.test(s)) return 'PRO';
  return s.toUpperCase();
}

function canonicalizeCockpitModelMetric(metric) {
  const raw = String(metric || '').trim().toLowerCase();
  if (!raw || COCKPIT_BUCKET_METRICS.has(raw)) return '';
  if (/-tiered\b|-sonar\b|-image\b/.test(raw)) return '';
  return raw
    .replace(/-\((low|medium|high|xhigh)\)/g, '-$1')
    .replace(/\((low|medium|high|xhigh)\)/g, '$1')
    .replace(/^claude-(opus|sonnet)-(\d+)\.(\d+)/, 'claude-$1-$2-$3');
}

function isBlockedModelEntry(m) {
  if (!m) return true;
  const id = typeof m === 'string' ? m.trim() : String(m.id || '').trim();
  if (!id) return true;
  if (/^byom\//i.test(id)) return true;
  const display = typeof m === 'object' ? String(m.displayName || m.name || m.label || '') : '';
  if (BLOCKED_BRAND_RE.test(id) || BLOCKED_BRAND_RE.test(display)) return true;
  return false;
}

function sanitizeModelsList(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((m) => !isBlockedModelEntry(m));
}

function isBlockedNickEntry(item) {
  if (!item || typeof item !== 'object') return true;
  const authMode = String(item.authMode || '').trim().toLowerCase();
  if (authMode === 'byom-api' || authMode === 'byom-chatgpt' || authMode === 'byom') return true;

  const rawProv = String(item.provider || '').trim().toLowerCase();
  if (rawProv === 'byom' || BLOCKED_BRAND_RE.test(rawProv)) return true;

  const id = String(item.id || '').trim().toLowerCase();
  const label = String(item.label || item.accountName || '').trim();
  const byomAcc = String(item.byomAccountId || '').trim().toLowerCase();
  const byomProv = String(item.byomProviderId || '').trim().toLowerCase();

  if (id && (BLOCKED_NICK_IDS.has(id) || /^byom-/i.test(id) || BLOCKED_BRAND_RE.test(id) || /\bchatgpt1\b/i.test(id))) {
    return true;
  }
  if (byomAcc && (BLOCKED_NICK_IDS.has(byomAcc) || BLOCKED_BRAND_RE.test(byomAcc) || byomAcc === '5812f5')) {
    return true;
  }
  if (byomProv && BLOCKED_BRAND_RE.test(byomProv)) {
    return true;
  }
  if (label && BLOCKED_NICK_LABELS_RE.test(label)) {
    return true;
  }
  return false;
}

function sanitizeNicksList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (isBlockedNickEntry(item)) continue;
    const next = { ...item };
    const normProv = normalizeProvider(next.provider);
    if (normProv) {
      next.provider = normProv;
    } else if (next.authMode === 'codex-default' || next.authMode === 'codex-home') {
      next.provider = 'gpt';
    }
    if (Array.isArray(next.modelIds)) {
      next.modelIds = next.modelIds.filter((mid) => !isBlockedModelEntry(mid));
    }
    out.push(next);
  }
  return out;
}

/**
 * Validate a task's project directory path safely (no shell metachars, no .asar, must be a real directory).
 */
function isSafeTaskProjectDir(dir, { mustExist = true } = {}) {
  if (typeof dir !== 'string') return false;
  const trimmed = dir.trim();
  if (!trimmed) return false;
  if (/[\x00\r\n"&|<>^%]/.test(trimmed)) return false;
  if (/\.asar(?:[\\/]|$)/i.test(trimmed)) return false;
  let resolved;
  try {
    resolved = path.resolve(trimmed);
  } catch {
    return false;
  }
  if (/[\x00\r\n"&|<>^%]/.test(resolved) || /\.asar(?:[\\/]|$)/i.test(resolved)) {
    return false;
  }
  if (!mustExist) return true;
  try {
    return fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
  } catch {
    return false;
  }
}

function normalizeDriveLetter(p) {
  return process.platform === 'win32' ? String(p).replace(/^[a-z]:/, (m) => m.toUpperCase()) : String(p);
}

function isSubPath(parentPath, childPath) {
  const p = normalizeDriveLetter(parentPath);
  const c = normalizeDriveLetter(childPath);
  const rel = path.relative(p, c);
  return Boolean(rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !rel.startsWith('../') && !path.isAbsolute(rel));
}

function resolveRealWithMissingTail(targetPath) {
  const resolved = path.resolve(targetPath);
  let probe = resolved;
  for (;;) {
    let st = null;
    try {
      st = fs.lstatSync(probe);
    } catch (err) {
      if (err && err.code === 'ENOENT') st = null;
      else throw err;
    }
    if (st) {
      const realProbe = fs.realpathSync(probe);
      const tail = path.relative(probe, resolved);
      return tail ? path.join(realProbe, tail) : realProbe;
    }
    const parent = path.dirname(probe);
    if (parent === probe) return resolved;
    probe = parent;
  }
}

function verifySafeNickPath(nicksRoot, targetDir) {
  if (!nicksRoot || typeof nicksRoot !== 'string' || !targetDir || typeof targetDir !== 'string') {
    throw new Error('Đường dẫn kiểm tra nick không hợp lệ');
  }
  const resolvedRoot = path.resolve(nicksRoot);
  const resolvedTarget = path.resolve(targetDir);
  if (!isSubPath(resolvedRoot, resolvedTarget)) {
    throw new Error('Đường dẫn profile nick nằm ngoài thư mục gốc nicks');
  }

  let realRoot;
  try {
    realRoot = resolveRealWithMissingTail(resolvedRoot);
  } catch {
    throw new Error('Không xác minh được đường dẫn thực của thư mục gốc nicks');
  }

  let probe = resolvedTarget;
  for (;;) {
    let st = null;
    try {
      st = fs.lstatSync(probe);
    } catch (err) {
      if (err && err.code === 'ENOENT') st = null;
      else throw err;
    }
    if (st) {
      let realProbe;
      try {
        realProbe = fs.realpathSync(probe);
      } catch {
        throw new Error('Đường dẫn nick chứa symlink/junction lỗi không hợp lệ');
      }
      if (isSubPath(resolvedRoot, probe)) {
        if (!isSubPath(realRoot, realProbe)) {
          throw new Error('Đường dẫn thực của tổ tiên profile nick trỏ ra ngoài thư mục nicks cho phép');
        }
      } else {
        const expectedRealRoot = probe === resolvedRoot ? realProbe : path.join(realProbe, path.relative(probe, resolvedRoot));
        const sameRoot =
          process.platform === 'win32'
            ? expectedRealRoot.toLowerCase() === realRoot.toLowerCase()
            : expectedRealRoot === realRoot;
        if (!sameRoot) {
          throw new Error('Thư mục gốc nicks không khớp đường dẫn thực');
        }
      }
      const tail = path.relative(probe, resolvedTarget);
      const effectiveReal = tail ? path.join(realProbe, tail) : realProbe;
      if (!isSubPath(realRoot, effectiveReal)) {
        throw new Error('Đường dẫn thực của profile nick nằm ngoài thư mục nicks cho phép');
      }
      return effectiveReal;
    }
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }

  throw new Error('Không tìm thấy thư mục tổ tiên hợp lệ cho profile nick');
}

function clampText(val, maxLen) {
  if (val == null) return '';
  const str = String(val).trim();
  return str.length > maxLen ? str.slice(0, maxLen) : str;
}

/**
 * Sanitize a task DTO arriving from Renderer over IPC:
 * drops Main-managed execution state (`secondarySessions`, `primarySession`, `runVersion`, `runStartedAt`),
 * caps `agents` to `MAX_AGENTS`, and clamps string field lengths.
 */
function sanitizeTaskFromRenderer(rawTask) {
  if (!rawTask || typeof rawTask !== 'object' || Array.isArray(rawTask)) {
    return {};
  }
  const src = rawTask;
  const out = {};
  if (typeof src.id === 'string' && src.id.trim()) out.id = clampText(src.id, 64);
  if (src.title !== undefined) out.title = clampText(src.title, MAX_TASK_TITLE_LEN);
  if (src.project !== undefined) out.project = clampText(src.project, MAX_TASK_PROJECT_LEN);
  if (src.goal !== undefined) out.goal = clampText(src.goal, MAX_TASK_GOAL_LEN);
  if (src.codexReview !== undefined) out.codexReview = Boolean(src.codexReview);
  if (typeof src.status === 'string' && STATUSES.includes(src.status.trim())) out.status = src.status.trim();
  if (src.chatMode === 'new' || src.chatMode === 'existing') out.chatMode = src.chatMode;
  if (src.conversationId !== undefined) {
    out.conversationId = src.conversationId ? clampText(src.conversationId, MAX_CONV_ID_LEN) || null : null;
  }
  if (typeof src.createdAt === 'string' && src.createdAt.trim()) out.createdAt = clampText(src.createdAt, 64);
  if (typeof src.autoLaunchSecondary === 'boolean') out.autoLaunchSecondary = src.autoLaunchSecondary;
  if (Array.isArray(src.agents)) {
    out.agents = src.agents.slice(0, MAX_AGENTS).map((a) => {
      if (!a || typeof a !== 'object') return {};
      return {
        name: a.name != null ? clampText(a.name, 48) : '',
        model: a.model != null ? clampText(a.model, MAX_AGENT_MODEL_LEN) : '',
        mission: a.mission != null ? clampText(a.mission, MAX_AGENT_MISSION_LEN) : '',
        nickId: a.nickId != null && String(a.nickId).trim() ? clampText(a.nickId, MAX_NICK_ID_LEN) : null,
      };
    });
  }
  return out;
}

module.exports = {
  STATUSES,
  NAME_RE,
  NICK_PROVIDERS,
  NICK_AUTH_MODES,
  NICK_ID_RE,
  ACCOUNT_ID_RE,
  MAX_AGENTS,
  MAX_TASK_TITLE_LEN,
  MAX_TASK_PROJECT_LEN,
  MAX_TASK_GOAL_LEN,
  MAX_AGENT_MISSION_LEN,
  MAX_AGENT_MODEL_LEN,
  MAX_NICK_ID_LEN,
  MAX_CONV_ID_LEN,
  MAIN_MANAGED_TASK_FIELDS,
  BLOCKED_BRAND_RE,
  BLOCKED_NICK_IDS,
  BLOCKED_NICK_LABELS_RE,
  COCKPIT_BUCKET_METRICS,
  clampText,
  sanitizeTaskFromRenderer,
  sanitizeEmail,
  sanitizeNickname,
  uniqueAgentNames,
  normalizeProvider,
  providerOf,
  parsePercent,
  normalizePlanTier,
  canonicalizeCockpitModelMetric,
  isBlockedModelEntry,
  sanitizeModelsList,
  isBlockedNickEntry,
  sanitizeNicksList,
  isSafeTaskProjectDir,
  normalizeDriveLetter,
  isSubPath,
  verifySafeNickPath,
};
