'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const { redactSecrets } = require('../core/redact');
const {
  sanitizeEmail,
  normalizeProvider,
  providerOf,
  parsePercent,
  normalizePlanTier,
  canonicalizeCockpitModelMetric,
  sanitizeModelsList,
  sanitizeNicksList,
  verifySafeNickPath,
} = require('../core/schema');
const cockpitClient = require('./cockpit-ws-client');
const codexManager = require('./codex-manager');

const HOME = os.homedir();
const VERIFY_GOOGLE_URL = 'https://accounts.google.com/AccountChooser';

const GPT_CODEX_MODELS_BY_TIER = {
  PRO: [
    { id: 'gpt-5.4', displayName: 'GPT-5.4', provider: 'gpt' },
    { id: 'gpt-5.4-pro', displayName: 'GPT-5.4 Pro', provider: 'gpt' },
    { id: 'gpt-5.3-codex', displayName: 'GPT-5.3 Codex', provider: 'gpt' },
    { id: 'gpt-5.2-codex', displayName: 'GPT-5.2 Codex', provider: 'gpt' },
    { id: 'o3-pro', displayName: 'o3-pro', provider: 'gpt' },
    { id: 'codex-mini-latest', displayName: 'Codex Mini (Latest)', provider: 'gpt' },
  ],
  PLUS: [
    { id: 'gpt-5.3-codex', displayName: 'GPT-5.3 Codex', provider: 'gpt' },
    { id: 'gpt-5.2-codex', displayName: 'GPT-5.2 Codex', provider: 'gpt' },
    { id: 'gpt-5.2', displayName: 'GPT-5.2', provider: 'gpt' },
    { id: 'codex-mini-latest', displayName: 'Codex Mini (Latest)', provider: 'gpt' },
  ],
  FREE: [
    { id: 'codex-mini-latest', displayName: 'Codex Mini (Latest)', provider: 'gpt' },
  ],
};

const AG_ULTRA_MODELS = [
  { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', provider: 'gemini' },
  { id: 'gemini-4-neon-xhigh', displayName: 'Gemini 4 Neon (XHigh)', provider: 'gemini' },
  { id: 'gemini-4-neon-medium', displayName: 'Gemini 4 Neon (Medium)', provider: 'gemini' },
  { id: 'gemini-4-neon-low', displayName: 'Gemini 4 Neon (Low)', provider: 'gemini' },
  { id: 'gemini-4-carbon-high', displayName: 'Gemini 4 Carbon (High)', provider: 'gemini' },
  { id: 'gemini-4-carbon-medium', displayName: 'Gemini 4 Carbon (Medium)', provider: 'gemini' },
  { id: 'gemini-4-carbon-low', displayName: 'Gemini 4 Carbon (Low)', provider: 'gemini' },
  { id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)', provider: 'gemini' },
  { id: 'gemini-4-hydrogen-xhigh', displayName: 'Gemini 4 Hydrogen (XHigh)', provider: 'gemini' },
  { id: 'gemini-4-hydrogen-medium', displayName: 'Gemini 4 Hydrogen (Medium)', provider: 'gemini' },
  { id: 'gemini-4-hydrogen-low', displayName: 'Gemini 4 Hydrogen (Low)', provider: 'gemini' },
  { id: 'gemini-3-flash', displayName: 'Gemini 3 Flash', provider: 'gemini' },
  { id: 'gemini-pro-orchestrator-neon', displayName: 'Orchestrator (Neon)', provider: 'gemini' },
  { id: 'gemini-pro-orchestrator', displayName: 'Orchestrator (Carbon)', provider: 'gemini' },
  { id: 'gemini-pro-orchestrator-argon', displayName: 'Orchestrator (Argon)', provider: 'gemini' },
  { id: 'claude-opus-5-5-high', displayName: 'Claude Opus 5.5 (High)', provider: 'claude' },
  { id: 'claude-opus-5-5-medium', displayName: 'Claude Opus 5.5 (Medium)', provider: 'claude' },
  { id: 'claude-opus-5-5-low', displayName: 'Claude Opus 5.5 (Low)', provider: 'claude' },
  { id: 'claude-sonnet-5-5-high', displayName: 'Claude Sonnet 5.5 (High)', provider: 'claude' },
  { id: 'claude-sonnet-5-5-medium', displayName: 'Claude Sonnet 5.5 (Medium)', provider: 'claude' },
  { id: 'claude-sonnet-5-5-low', displayName: 'Claude Sonnet 5.5 (Low)', provider: 'claude' },
];

const AG_PRO_MODELS = [
  { id: 'gemini-4-carbon-high', displayName: 'Gemini 4 Carbon (High)', provider: 'gemini' },
  { id: 'gemini-4-carbon-medium', displayName: 'Gemini 4 Carbon (Medium)', provider: 'gemini' },
  { id: 'gemini-4-carbon-low', displayName: 'Gemini 4 Carbon (Low)', provider: 'gemini' },
  { id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)', provider: 'gemini' },
  { id: 'gemini-4-hydrogen-medium', displayName: 'Gemini 4 Hydrogen (Medium)', provider: 'gemini' },
  { id: 'gemini-4-hydrogen-low', displayName: 'Gemini 4 Hydrogen (Low)', provider: 'gemini' },
  { id: 'gemini-3-flash', displayName: 'Gemini 3 Flash', provider: 'gemini' },
  { id: 'claude-sonnet-5-5-high', displayName: 'Claude Sonnet 5.5 (High)', provider: 'claude' },
  { id: 'claude-sonnet-5-5-medium', displayName: 'Claude Sonnet 5.5 (Medium)', provider: 'claude' },
  { id: 'claude-sonnet-5-5-low', displayName: 'Claude Sonnet 5.5 (Low)', provider: 'claude' },
];

const AG_FREE_MODELS = [
  { id: 'gemini-3-flash', displayName: 'Gemini 3 Flash', provider: 'gemini' },
  { id: 'gemini-3.1-flash-lite', displayName: 'Gemini 3.1 Flash Lite', provider: 'gemini' },
  { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', provider: 'gemini' },
  { id: 'gemini-4-hydrogen-medium', displayName: 'Gemini 4 Hydrogen (Medium)', provider: 'gemini' },
  { id: 'gemini-4-hydrogen-low', displayName: 'Gemini 4 Hydrogen (Low)', provider: 'gemini' },
];

const DEFAULT_AG_MODELS = [
  { id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)', provider: 'gemini' },
  { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', provider: 'gemini' },
  { id: 'gemini-4-carbon-high', displayName: 'Gemini 4 Carbon (High)', provider: 'gemini' },
];

let cachedDatabaseSync = undefined;
function getSqliteDatabaseSync() {
  if (cachedDatabaseSync !== undefined) return cachedDatabaseSync;
  try {
    const mod = require('node:sqlite');
    cachedDatabaseSync = mod && typeof mod.DatabaseSync === 'function' ? mod.DatabaseSync : null;
  } catch {
    cachedDatabaseSync = null;
  }
  return cachedDatabaseSync;
}

function withReadOnlySqlite(dbPath, fn) {
  if (!dbPath || typeof dbPath !== 'string' || !fs.existsSync(dbPath)) return null;
  const DatabaseSync = getSqliteDatabaseSync();
  if (!DatabaseSync) return null;
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    return fn(db);
  } catch {
    return null;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
}

function cockpitNickId(prefix, accountId) {
  const hash16 = crypto.createHash('sha256').update(String(accountId)).digest('hex').slice(0, 16);
  return `${prefix}-${hash16}`;
}

function toIsoTimestamp(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    const ms = raw >= 1e11 ? raw : raw * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const str = String(raw).trim();
  if (!str) return null;
  if (/^\d+(?:\.\d+)?$/.test(str)) {
    const num = Number(str);
    if (!Number.isFinite(num) || num <= 0) return null;
    const ms = num >= 1e11 ? num : num * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function parsePctValue(raw) {
  if (raw == null || raw === '') return null;
  const n = typeof raw === 'number' ? raw : parseFloat(String(raw).replace('%', ''));
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function normalizeCatalogModel(m) {
  const quotaRemaining = m.quotaRemaining ?? null;
  const weeklyRemaining = m.weeklyRemaining ?? null;
  return {
    id: m.id,
    displayName: m.displayName || m.id,
    provider: m.provider || providerOf(m.id),
    quotaRemaining,
    quotaPercent: m.quotaPercent !== undefined ? m.quotaPercent : parsePercent(quotaRemaining),
    quotaResets: m.quotaResets || null,
    weeklyRemaining,
    weeklyPercent: m.weeklyPercent !== undefined ? m.weeklyPercent : parsePercent(weeklyRemaining),
    weeklyResets: m.weeklyResets || null,
  };
}

function makeNullQuotaModel(id, displayName, provider) {
  return {
    id,
    displayName: displayName || id,
    provider: provider || providerOf(id),
    quotaRemaining: null,
    quotaPercent: null,
    quotaResets: null,
    weeklyRemaining: null,
    weeklyPercent: null,
    weeklyResets: null,
  };
}

function filterNickAvailableModels(models) {
  return sanitizeModelsList(models).filter((m) => {
    if (m.quotaPercent !== null && m.quotaPercent !== undefined && m.quotaPercent <= 0) return false;
    if (m.weeklyPercent != null && m.weeklyPercent <= 0) return false;
    return true;
  });
}

function buildAgQuotaGridCells({ g5Pct, g5Iso, gwPct, gwIso, c5Pct, c5Iso, cwPct, cwIso }) {
  const claudeBlocked = Boolean(cwPct !== null && cwPct <= 0);
  return [
    { key: 'gemini-5h', label: 'Gemini · 5h', pct: g5Pct, resetAt: g5Iso, blockedByWeekly: false, note: null },
    { key: 'gemini-weekly', label: 'Gemini · Weekly', pct: gwPct, resetAt: gwIso, blockedByWeekly: false, note: null },
    {
      key: 'claude-5h',
      label: 'Claude · 5h',
      pct: claudeBlocked ? null : c5Pct,
      resetAt: claudeBlocked ? null : c5Iso,
      blockedByWeekly: claudeBlocked,
      note: claudeBlocked ? 'Đã đạt giới hạn tuần' : null,
    },
    { key: 'claude-weekly', label: 'Claude · Weekly', pct: cwPct, resetAt: cwIso, blockedByWeekly: false, note: null },
  ];
}

function buildGptQuotaGridCells({ shortPct, shortResetAt = null, weeklyPct, weeklyResetAt = null }) {
  const blockedByWeekly = Boolean(weeklyPct !== null && weeklyPct <= 0);
  return [
    {
      key: 'codex-5h',
      label: 'GPT · Codex · 5h',
      pct: shortPct,
      resetAt: shortResetAt,
      blockedByWeekly,
      note: blockedByWeekly ? 'Đã đạt giới hạn tuần' : null,
    },
    {
      key: 'codex-weekly',
      label: 'GPT · Codex · Weekly',
      pct: weeklyPct,
      resetAt: weeklyResetAt,
      blockedByWeekly: false,
      note: null,
    },
  ];
}

function buildAgQuotaGridFromModels(nativeAgModels) {
  if (!Array.isArray(nativeAgModels) || !nativeAgModels.length) return null;
  const gemModel =
    nativeAgModels.find((m) => /gemini|orchestrator/i.test(m.id) && (m.quotaPercent !== null || m.weeklyPercent !== null)) ||
    nativeAgModels.find((m) => /gemini|orchestrator/i.test(m.id)) ||
    null;
  const claudeModel =
    nativeAgModels.find((m) => /claude|opus|sonnet/i.test(m.id) && (m.quotaPercent !== null || m.weeklyPercent !== null)) ||
    nativeAgModels.find((m) => /claude|opus|sonnet/i.test(m.id)) ||
    null;
  const hasAnyQuota =
    Boolean(gemModel && (gemModel.quotaPercent !== null || gemModel.weeklyPercent !== null)) ||
    Boolean(claudeModel && (claudeModel.quotaPercent !== null || claudeModel.weeklyPercent !== null));
  if (!hasAnyQuota) return null;

  return buildAgQuotaGridCells({
    g5Pct: gemModel && gemModel.quotaPercent !== null ? Math.round(gemModel.quotaPercent) : null,
    g5Iso: (gemModel && gemModel.quotaResets) || null,
    gwPct: gemModel && gemModel.weeklyPercent != null ? Math.round(gemModel.weeklyPercent) : null,
    gwIso: (gemModel && gemModel.weeklyResets) || null,
    c5Pct: claudeModel && claudeModel.quotaPercent !== null ? Math.round(claudeModel.quotaPercent) : null,
    c5Iso: (claudeModel && claudeModel.quotaResets) || null,
    cwPct: claudeModel && claudeModel.weeklyPercent != null ? Math.round(claudeModel.weeklyPercent) : null,
    cwIso: (claudeModel && claudeModel.weeklyResets) || null,
  });
}

function computeReadyQuotaPct({ readyState, disabled, isReady, canSwitchAndPin, quotaGrid, availableModels, models }) {
  if (
    disabled ||
    readyState === 'exhausted' ||
    readyState === 'offline' ||
    readyState === 'needs_verification' ||
    (!isReady && !canSwitchAndPin)
  ) {
    return 0;
  }

  const fiveHourPcts = [];
  const weeklyFallbackPcts = [];
  let sawAnyMeasuredQuota = false;

  if (Array.isArray(quotaGrid)) {
    const byKey = new Map(quotaGrid.filter((c) => c && c.key).map((c) => [c.key, c]));
    for (const [fiveKey, weekKey] of [
      ['gemini-5h', 'gemini-weekly'],
      ['claude-5h', 'claude-weekly'],
      ['codex-5h', 'codex-weekly'],
    ]) {
      const c5 = byKey.get(fiveKey);
      const cw = byKey.get(weekKey);
      if (c5 && typeof c5.pct === 'number' && Number.isFinite(c5.pct)) sawAnyMeasuredQuota = true;
      if (cw && typeof cw.pct === 'number' && Number.isFinite(cw.pct)) sawAnyMeasuredQuota = true;
      if (c5 && c5.blockedByWeekly) continue;
      if (cw && typeof cw.pct === 'number' && cw.pct <= 0) continue;
      if (c5 && typeof c5.pct === 'number' && Number.isFinite(c5.pct)) {
        if (c5.pct > 0) fiveHourPcts.push(Math.max(0, Math.min(100, Math.round(c5.pct))));
      } else if (cw && typeof cw.pct === 'number' && Number.isFinite(cw.pct) && cw.pct > 0) {
        weeklyFallbackPcts.push(Math.max(0, Math.min(100, Math.round(cw.pct))));
      }
    }
  }

  for (const m of Array.isArray(models) ? models : []) {
    if (!m) continue;
    if (typeof m.quotaPercent === 'number' && Number.isFinite(m.quotaPercent)) sawAnyMeasuredQuota = true;
    if (typeof m.weeklyPercent === 'number' && Number.isFinite(m.weeklyPercent)) sawAnyMeasuredQuota = true;
  }
  for (const m of Array.isArray(availableModels) ? availableModels : []) {
    if (!m) continue;
    if (m.weeklyPercent != null && m.weeklyPercent <= 0) continue;
    if (typeof m.quotaPercent === 'number' && Number.isFinite(m.quotaPercent)) {
      if (m.quotaPercent > 0) fiveHourPcts.push(Math.max(0, Math.min(100, Math.round(m.quotaPercent))));
    } else if (typeof m.weeklyPercent === 'number' && Number.isFinite(m.weeklyPercent) && m.weeklyPercent > 0) {
      weeklyFallbackPcts.push(Math.max(0, Math.min(100, Math.round(m.weeklyPercent))));
    }
  }

  if (fiveHourPcts.length > 0) return Math.max(0, Math.min(100, Math.max(...fiveHourPcts)));
  if (weeklyFallbackPcts.length > 0) return Math.max(0, Math.min(100, Math.max(...weeklyFallbackPcts)));
  return sawAnyMeasuredQuota ? 0 : 100;
}

function buildDemoCockpitOverview() {
  const now = Date.now();
  const isoInHours = (h) => new Date(now + Math.round(h * 3600 * 1000)).toISOString();
  const isoAgoMin = (m) => new Date(now - Math.round(m * 60 * 1000)).toISOString();

  const alphaG5Iso = isoInHours(3.5);
  const alphaGwIso = isoInHours(24 * 5 + 6);
  const alphaCwIso = isoInHours(24 * 4 + 12);

  const betaG5Iso = isoInHours(4.2);
  const betaGwIso = isoInHours(24 * 5 + 14);
  const betaC5Iso = isoInHours(4.8);
  const betaCwIso = isoInHours(24 * 3 + 8);

  const cxShortIso = isoInHours(2.5);
  const cxWeeklyIso = isoInHours(24 * 4 + 18);

  return {
    installed: true,
    demo: true,
    cockpitDir: null,
    antigravity: {
      currentId: 'demo-ag-alpha',
      accounts: [
        {
          accountId: 'demo-ag-alpha',
          email: 'team.alpha@example.com',
          name: 'Team Alpha',
          planTier: 'ULTRA',
          isCurrent: true,
          disabled: false,
          readyState: 'ready',
          readyQuotaPct: 82,
          lastSwitchedAt: isoAgoMin(25),
          lastRefreshedAt: isoAgoMin(2),
          buckets: {
            g5Pct: 82,
            g5Iso: alphaG5Iso,
            gwPct: 89,
            gwIso: alphaGwIso,
            c5Pct: null,
            c5Iso: null,
            cwPct: 0,
            cwIso: alphaCwIso,
            claudeBlocked: true,
          },
          quotaGrid: buildAgQuotaGridCells({
            g5Pct: 82,
            g5Iso: alphaG5Iso,
            gwPct: 89,
            gwIso: alphaGwIso,
            c5Pct: 100,
            c5Iso: null,
            cwPct: 0,
            cwIso: alphaCwIso,
          }),
          modelQuotas: new Map([
            ['gemini-4-hydrogen-high', { id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)', pct: 82, resetAt: alphaG5Iso }],
            ['gemini-4-neon-high', { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', pct: 82, resetAt: alphaG5Iso }],
            ['gemini-4-carbon-high', { id: 'gemini-4-carbon-high', displayName: 'Gemini 4 Carbon (High)', pct: 82, resetAt: alphaG5Iso }],
            ['gemini-3-flash', { id: 'gemini-3-flash', displayName: 'Gemini 3 Flash', pct: 82, resetAt: alphaG5Iso }],
            ['claude-opus-5-5-high', { id: 'claude-opus-5-5-high', displayName: 'Claude Opus 5.5 (High)', pct: 0, resetAt: null }],
            ['claude-sonnet-5-5-high', { id: 'claude-sonnet-5-5-high', displayName: 'Claude Sonnet 5.5 (High)', pct: 0, resetAt: null }],
          ]),
        },
        {
          accountId: 'demo-ag-beta',
          email: 'team.beta@example.com',
          name: 'Team Beta',
          planTier: 'ULTRA',
          isCurrent: false,
          disabled: false,
          readyState: 'ready',
          readyQuotaPct: 100,
          lastSwitchedAt: isoAgoMin(180),
          lastRefreshedAt: isoAgoMin(2),
          buckets: {
            g5Pct: 76,
            g5Iso: betaG5Iso,
            gwPct: 88,
            gwIso: betaGwIso,
            c5Pct: 100,
            c5Iso: betaC5Iso,
            cwPct: 4,
            cwIso: betaCwIso,
            claudeBlocked: false,
          },
          quotaGrid: buildAgQuotaGridCells({
            g5Pct: 76,
            g5Iso: betaG5Iso,
            gwPct: 88,
            gwIso: betaGwIso,
            c5Pct: 100,
            c5Iso: betaC5Iso,
            cwPct: 4,
            cwIso: betaCwIso,
          }),
          modelQuotas: new Map([
            ['gemini-4-hydrogen-high', { id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)', pct: 76, resetAt: betaG5Iso }],
            ['gemini-4-neon-high', { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', pct: 76, resetAt: betaG5Iso }],
            ['gemini-4-carbon-high', { id: 'gemini-4-carbon-high', displayName: 'Gemini 4 Carbon (High)', pct: 76, resetAt: betaG5Iso }],
            ['gemini-3-flash', { id: 'gemini-3-flash', displayName: 'Gemini 3 Flash', pct: 76, resetAt: betaG5Iso }],
            ['claude-opus-5-5-high', { id: 'claude-opus-5-5-high', displayName: 'Claude Opus 5.5 (High)', pct: 100, resetAt: betaC5Iso }],
            ['claude-sonnet-5-5-high', { id: 'claude-sonnet-5-5-high', displayName: 'Claude Sonnet 5.5 (High)', pct: 100, resetAt: betaC5Iso }],
          ]),
        },
        {
          accountId: 'demo-ag-free',
          email: 'verify.free@example.com',
          name: 'Verify Free',
          planTier: 'FREE',
          isCurrent: false,
          disabled: false,
          readyState: 'needs_verification',
          readyQuotaPct: 0,
          lastSwitchedAt: isoAgoMin(1440),
          lastRefreshedAt: null,
          buckets: null,
          quotaGrid: null,
          modelQuotas: new Map(),
        },
      ],
    },
    codex: {
      currentId: 'demo-cx-plus',
      accounts: [
        {
          accountId: 'demo-cx-plus',
          email: 'codex.plus@example.com',
          name: 'GPT · Codex Plus',
          planTier: 'PLUS',
          isCurrent: true,
          readyState: 'ready',
          readyQuotaPct: 64,
          lastSwitchedAt: isoAgoMin(45),
          lastRefreshedAt: isoAgoMin(3),
          shortPct: 64,
          shortResetAt: cxShortIso,
          weeklyPct: 72,
          weeklyResetAt: cxWeeklyIso,
          quotaGrid: buildGptQuotaGridCells({
            shortPct: 64,
            shortResetAt: cxShortIso,
            weeklyPct: 72,
            weeklyResetAt: cxWeeklyIso,
          }),
        },
      ],
    },
  };
}

function readIndexCurrentId(db) {
  try {
    const idxRow = db.prepare('SELECT state FROM account_index_state LIMIT 1').get();
    if (!idxRow || !idxRow.state) return null;
    const obj = JSON.parse(String(idxRow.state));
    if (!obj || typeof obj !== 'object') return null;
    const rawId = obj.current_id ?? obj.current_account_id ?? obj.account_id ?? null;
    return rawId != null && String(rawId).trim() ? String(rawId).trim() : null;
  } catch {
    return null;
  }
}

function readAccountSummaries(db) {
  try {
    const rows = db
      .prepare(
        'SELECT position, account_id, email, name, created_at, last_used, plan_type, subscription_active_until FROM summaries ORDER BY position ASC'
      )
      .all();
    const seen = new Set();
    const out = [];
    for (const r of rows) {
      if (!r || !r.account_id) continue;
      const aid = String(r.account_id).trim();
      if (!aid || seen.has(aid)) continue;
      seen.add(aid);
      out.push({
        position: typeof r.position === 'number' ? r.position : out.length,
        accountId: aid,
        email: r.email != null && String(r.email).trim() ? String(r.email).trim() : null,
        name: r.name != null && String(r.name).trim() ? String(r.name).trim() : null,
        createdAt: r.created_at,
        lastUsed: r.last_used,
        planType: r.plan_type != null && String(r.plan_type).trim() ? String(r.plan_type).trim() : null,
        subscriptionActiveUntil: r.subscription_active_until || null,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function readCockpitOverview(options = {}) {
  const hasExplicitDir = Boolean(options && Object.prototype.hasOwnProperty.call(options, 'cockpitDir') && options.cockpitDir !== undefined);
  if (!hasExplicitDir && process.env.AGY_SELFTEST_DEMO_ACCOUNTS === '1') {
    return buildDemoCockpitOverview();
  }
  const cockpitDir = cockpitClient.resolveCockpitDir(options);
  const liveAccountsRes =
    options && options.liveAccounts && typeof options.liveAccounts === 'object' ? options.liveAccounts : null;
  const liveList = liveAccountsRes && Array.isArray(liveAccountsRes.accounts) ? liveAccountsRes.accounts : [];
  const hasLiveWs = Boolean(liveAccountsRes && liveAccountsRes.source === 'ws' && liveList.length > 0);

  if ((!cockpitDir || typeof cockpitDir !== 'string' || !fs.existsSync(cockpitDir)) && !hasLiveWs) {
    return {
      installed: false,
      demo: false,
      cockpitDir: cockpitDir || null,
      antigravity: { currentId: null, accounts: [] },
      codex: { currentId: null, accounts: [] },
    };
  }

  const agDbPath = cockpitDir ? path.join(cockpitDir, 'antigravity_accounts.sqlite') : '';
  const agQuotaDbPath = cockpitDir ? path.join(cockpitDir, 'platform-quota-history-v1.sqlite') : '';
  const cxDbPath = cockpitDir ? path.join(cockpitDir, 'codex_accounts.sqlite') : '';
  const cxQuotaDbPath = cockpitDir ? path.join(cockpitDir, 'codex-quota-history-v1.sqlite') : '';

  const agBase = agDbPath
    ? withReadOnlySqlite(agDbPath, (db) => ({
        currentId: readIndexCurrentId(db),
        summaries: readAccountSummaries(db),
      }))
    : null;

  const liveById = new Map();
  for (const la of liveList) {
    if (la && la.id) liveById.set(String(la.id).trim(), la);
  }

  const mergedAgSummaries = [];
  const seenAgIds = new Set();
  for (const row of (agBase && agBase.summaries) || []) {
    seenAgIds.add(row.accountId);
    const live = liveById.get(row.accountId) || null;
    mergedAgSummaries.push({
      accountId: row.accountId,
      email: (live && live.email) || row.email || null,
      name: (live && live.name) || row.name || null,
      createdAt: row.createdAt,
      lastUsed: (live && live.last_used) ?? row.lastUsed,
      planType: (live && live.subscription_tier) || row.planType || null,
      disabled: Boolean(live && live.disabled),
      liveIsCurrent: live ? Boolean(live.is_current) : null,
    });
  }
  for (const la of liveList) {
    if (!la || !la.id || seenAgIds.has(la.id)) continue;
    seenAgIds.add(la.id);
    mergedAgSummaries.push({
      accountId: la.id,
      email: la.email || null,
      name: la.name || null,
      createdAt: null,
      lastUsed: la.last_used ?? null,
      planType: la.subscription_tier || null,
      disabled: Boolean(la.disabled),
      liveIsCurrent: Boolean(la.is_current),
    });
  }

  const currentJsonMeta =
    cockpitDir && typeof cockpitClient.readCurrentAccountJsonMeta === 'function'
      ? cockpitClient.readCurrentAccountJsonMeta(cockpitDir)
      : { accountId: null, email: null };

  const activeAgSummaries = mergedAgSummaries.filter((s) => s && !s.disabled);
  const findAgById = (id) => (id ? activeAgSummaries.find((s) => s.accountId === id) || null : null);
  const findAgByEmail = (email) => {
    if (!email) return null;
    const lower = String(email).trim().toLowerCase();
    return activeAgSummaries.find((s) => s.email && s.email.trim().toLowerCase() === lower) || null;
  };

  const liveReportedId =
    liveAccountsRes && typeof liveAccountsRes.currentAccountId === 'string' && liveAccountsRes.currentAccountId.trim()
      ? liveAccountsRes.currentAccountId.trim()
      : null;

  let effectiveAgCurrentId = null;
  if (hasLiveWs) {
    if (liveReportedId && findAgById(liveReportedId)) {
      effectiveAgCurrentId = liveReportedId;
    } else {
      const liveFlagged = activeAgSummaries.find((s) => s.liveIsCurrent === true);
      if (liveFlagged) {
        effectiveAgCurrentId = liveFlagged.accountId;
      } else if (currentJsonMeta.accountId && findAgById(currentJsonMeta.accountId)) {
        effectiveAgCurrentId = currentJsonMeta.accountId;
      } else if (currentJsonMeta.email && findAgByEmail(currentJsonMeta.email)) {
        effectiveAgCurrentId = findAgByEmail(currentJsonMeta.email).accountId;
      } else if (agBase && agBase.currentId && findAgById(agBase.currentId)) {
        effectiveAgCurrentId = agBase.currentId;
      } else {
        effectiveAgCurrentId = liveReportedId || currentJsonMeta.accountId || (agBase && agBase.currentId) || null;
      }
    }
  } else if (currentJsonMeta.accountId && findAgById(currentJsonMeta.accountId)) {
    effectiveAgCurrentId = currentJsonMeta.accountId;
  } else if (currentJsonMeta.email && findAgByEmail(currentJsonMeta.email)) {
    effectiveAgCurrentId = findAgByEmail(currentJsonMeta.email).accountId;
  } else if (liveReportedId && findAgById(liveReportedId)) {
    effectiveAgCurrentId = liveReportedId;
  } else if (agBase && agBase.currentId && findAgById(agBase.currentId)) {
    effectiveAgCurrentId = agBase.currentId;
  } else {
    effectiveAgCurrentId = currentJsonMeta.accountId || liveReportedId || (agBase && agBase.currentId) || null;
  }

  const agObsByAccount = new Map();
  if (mergedAgSummaries.length > 0 && agQuotaDbPath) {
    withReadOnlySqlite(agQuotaDbPath, (db) => {
      const cols = new Set(
        db
          .prepare('PRAGMA table_info(quota_observations)')
          .all()
          .map((c) => c && c.name)
      );
      if (!cols.has('account_id') || !cols.has('metric')) return;
      const selectLabel = cols.has('label') ? 'label' : "'' AS label";
      const selectReset = cols.has('reset_at') ? 'reset_at' : 'NULL AS reset_at';
      const whereClause = cols.has('platform') ? "WHERE platform = 'antigravity' AND account_id = ?" : 'WHERE account_id = ?';
      const stmt = db.prepare(
        `SELECT metric, ${selectLabel}, observed_at, remaining, ${selectReset}
         FROM (
           SELECT metric, ${selectLabel}, observed_at, remaining, ${selectReset},
                  ROW_NUMBER() OVER (PARTITION BY metric ORDER BY observed_at DESC) AS rn
           FROM quota_observations
           ${whereClause}
         )
         WHERE rn = 1`
      );
      for (const s of mergedAgSummaries) {
        const rows = stmt.all(s.accountId);
        agObsByAccount.set(s.accountId, Array.isArray(rows) ? rows : []);
      }
    });
  }

  const verifiedIds =
    options && options.verifiedAccountIds instanceof Set
      ? options.verifiedAccountIds
      : Array.isArray(options && options.verifiedAccountIds)
      ? new Set(options.verifiedAccountIds)
      : new Set();

  const agAccounts = [];
  for (const row of mergedAgSummaries) {
    const obsRows = agObsByAccount.get(row.accountId) || [];
    const latestByMetric = new Map();
    const modelQuotas = new Map();
    let maxObservedAt = null;

    for (const obs of obsRows) {
      if (!obs || !obs.metric) continue;
      const rawMetric = String(obs.metric).trim();
      const metricKey = rawMetric.toLowerCase();
      latestByMetric.set(metricKey, obs);
      let tsNum = 0;
      if (obs.observed_at != null) {
        const parsedTs = typeof obs.observed_at === 'number' ? obs.observed_at : Date.parse(String(obs.observed_at));
        if (Number.isFinite(parsedTs)) {
          tsNum = parsedTs;
          if (maxObservedAt === null || parsedTs > maxObservedAt) {
            maxObservedAt = parsedTs;
          }
        }
      }
      const canonicalModelId = canonicalizeCockpitModelMetric(metricKey);
      if (canonicalModelId) {
        const isExactCanonical = canonicalModelId === metricKey;
        const existing = modelQuotas.get(canonicalModelId);
        if (
          !existing ||
          tsNum > existing.observedAt ||
          (tsNum === existing.observedAt && isExactCanonical)
        ) {
          modelQuotas.set(canonicalModelId, {
            id: canonicalModelId,
            displayName: obs.label && String(obs.label).trim() ? String(obs.label).trim() : canonicalModelId,
            pct: parsePctValue(obs.remaining),
            resetAt: toIsoTimestamp(obs.reset_at),
            observedAt: tsNum,
          });
        }
      }
    }

    const g5 = latestByMetric.get('gemini-5h') || null;
    const gw = latestByMetric.get('gemini-weekly') || null;
    const c5 = latestByMetric.get('3p-5h') || latestByMetric.get('claude-5h') || null;
    const cw = latestByMetric.get('3p-weekly') || latestByMetric.get('claude-weekly') || null;

    const lastSwitchedAt = toIsoTimestamp(row.lastUsed || row.createdAt);
    const lastRefreshedAt = maxObservedAt !== null ? toIsoTimestamp(maxObservedAt) : null;
    const isCurrent = Boolean(!row.disabled && effectiveAgCurrentId && row.accountId === effectiveAgCurrentId);

    if (row.disabled) {
      agAccounts.push({
        accountId: row.accountId,
        email: row.email,
        name: row.name,
        planTier: normalizePlanTier(row.planType, 'FREE'),
        isCurrent: false,
        disabled: true,
        readyState: 'offline',
        readyQuotaPct: 0,
        lastSwitchedAt,
        lastRefreshedAt,
        buckets: null,
        quotaGrid: null,
        modelQuotas: new Map(),
      });
    } else if (!g5 && !gw && !verifiedIds.has(row.accountId)) {
      agAccounts.push({
        accountId: row.accountId,
        email: row.email,
        name: row.name,
        planTier: normalizePlanTier(row.planType, 'FREE'),
        isCurrent,
        disabled: false,
        readyState: 'needs_verification',
        readyQuotaPct: 0,
        lastSwitchedAt,
        lastRefreshedAt,
        buckets: null,
        quotaGrid: null,
        modelQuotas: new Map(),
      });
    } else {
      const g5Pct = g5 ? parsePctValue(g5.remaining) : null;
      const g5Iso = g5 ? toIsoTimestamp(g5.reset_at) : null;
      const gwPct = gw ? parsePctValue(gw.remaining) : null;
      const gwIso = gw ? toIsoTimestamp(gw.reset_at) : null;
      const c5Pct = c5 ? parsePctValue(c5.remaining) : null;
      const c5Iso = c5 ? toIsoTimestamp(c5.reset_at) : null;
      const cwPct = cw ? parsePctValue(cw.remaining) : null;
      const cwIso = cw ? toIsoTimestamp(cw.reset_at) : null;

      const has3pWeeklyOrWeekly = Boolean(cw || gw);
      const planTier = row.planType ? normalizePlanTier(row.planType) : has3pWeeklyOrWeekly ? 'ULTRA' : 'PRO';
      const claudeBlocked = Boolean(cwPct !== null && cwPct <= 0);
      const quotaGrid = buildAgQuotaGridCells({ g5Pct, g5Iso, gwPct, gwIso, c5Pct, c5Iso, cwPct, cwIso });

      const geminiHasQuota = Boolean((g5 || gw || verifiedIds.has(row.accountId)) && (g5Pct === null || g5Pct > 0) && (gwPct === null || gwPct > 0));
      const claudeHasQuota = Boolean(
        planTier !== 'FREE' &&
          !claudeBlocked &&
          (c5 || cw) &&
          (c5Pct === null || c5Pct > 0) &&
          (cwPct === null || cwPct > 0)
      );
      const readyState = geminiHasQuota || claudeHasQuota ? 'ready' : 'exhausted';
      const readyQuotaPct = computeReadyQuotaPct({
        readyState,
        disabled: false,
        isReady: readyState === 'ready',
        canSwitchAndPin: readyState === 'ready',
        quotaGrid,
        availableModels: [],
        models: [],
      });

      agAccounts.push({
        accountId: row.accountId,
        email: row.email,
        name: row.name,
        planTier,
        isCurrent,
        disabled: false,
        readyState,
        readyQuotaPct,
        lastSwitchedAt,
        lastRefreshedAt,
        buckets: {
          g5Pct,
          g5Iso,
          gwPct,
          gwIso,
          c5Pct: claudeBlocked ? null : c5Pct,
          c5Iso: claudeBlocked ? null : c5Iso,
          cwPct,
          cwIso,
          claudeBlocked,
        },
        quotaGrid,
        modelQuotas,
      });
    }
  }

  const cxBase = cxDbPath
    ? withReadOnlySqlite(cxDbPath, (db) => ({
        currentId: readIndexCurrentId(db),
        summaries: readAccountSummaries(db),
      }))
    : null;

  const cxSampleByAccount = new Map();
  if (cxBase && cxBase.summaries.length > 0 && cxQuotaDbPath) {
    withReadOnlySqlite(cxQuotaDbPath, (db) => {
      const cols = new Set(
        db
          .prepare('PRAGMA table_info(quota_samples)')
          .all()
          .map((c) => c && c.name)
      );
      if (!cols.has('account_id')) return;
      const selShortReset = cols.has('short_reset_at') ? 'short_reset_at' : 'NULL AS short_reset_at';
      const selWeeklyReset = cols.has('weekly_reset_at') ? 'weekly_reset_at' : 'NULL AS weekly_reset_at';
      const stmt = db.prepare(
        `SELECT short_remaining, weekly_remaining, observed_at, ${selShortReset}, ${selWeeklyReset}
         FROM quota_samples
         WHERE account_id = ?
         ORDER BY observed_at DESC
         LIMIT 1`
      );
      for (const s of cxBase.summaries) {
        const sample = stmt.get(s.accountId);
        if (sample) cxSampleByAccount.set(s.accountId, sample);
      }
    });
  }

  const cxAccounts = [];
  if (cxBase && cxBase.summaries.length > 0) {
    for (const row of cxBase.summaries) {
      const sample = cxSampleByAccount.get(row.accountId) || null;
      const shortPct = sample ? parsePctValue(sample.short_remaining) : null;
      const weeklyPct = sample ? parsePctValue(sample.weekly_remaining) : null;
      const shortResetAt = sample ? toIsoTimestamp(sample.short_reset_at) : null;
      const weeklyResetAt = sample ? toIsoTimestamp(sample.weekly_reset_at) : null;
      const lastSwitchedAt = toIsoTimestamp(row.lastUsed || row.createdAt);
      const lastRefreshedAt = sample ? toIsoTimestamp(sample.observed_at) : null;
      const isCurrent = Boolean(cxBase.currentId && row.accountId === cxBase.currentId);
      const planTier = normalizePlanTier(row.planType, 'PLUS');
      const hasGrid = shortPct !== null || weeklyPct !== null;
      const quotaGrid = hasGrid ? buildGptQuotaGridCells({ shortPct, shortResetAt, weeklyPct, weeklyResetAt }) : null;
      const isExhausted = Boolean(
        hasGrid && ((shortPct !== null && shortPct <= 0) || (weeklyPct !== null && weeklyPct <= 0))
      );
      const readyState = isExhausted ? 'exhausted' : 'ready';
      const readyQuotaPct = computeReadyQuotaPct({
        readyState,
        disabled: false,
        isReady: readyState === 'ready',
        canSwitchAndPin: false,
        quotaGrid,
        availableModels: [],
        models: [],
      });

      cxAccounts.push({
        accountId: row.accountId,
        email: row.email,
        name: row.name,
        planTier,
        isCurrent,
        readyState,
        readyQuotaPct,
        lastSwitchedAt,
        lastRefreshedAt,
        shortPct,
        shortResetAt,
        weeklyPct,
        weeklyResetAt,
        quotaGrid,
      });
    }
  }

  const installed = Boolean(
    hasLiveWs ||
      mergedAgSummaries.length > 0 ||
      (cxBase && cxBase.summaries.length > 0) ||
      (agDbPath && fs.existsSync(agDbPath)) ||
      (cxDbPath && fs.existsSync(cxDbPath))
  );
  return {
    installed,
    demo: false,
    cockpitDir,
    antigravity: {
      currentId: effectiveAgCurrentId,
      accounts: agAccounts,
    },
    codex: {
      currentId: (cxBase && cxBase.currentId) || null,
      accounts: cxAccounts,
    },
  };
}

function isFreeTierAllowedAgModelId(idLower) {
  if (!idLower) return false;
  if (/claude|opus|sonnet|gemini-4-neon|gemini-4-carbon|orchestrator|-xhigh|gemini-4-hydrogen-high/i.test(idLower)) {
    return false;
  }
  return /^gemini-(?:3|2\.5|4-hydrogen-(?:low|medium))/i.test(idLower);
}

function isProTierAllowedAgModelId(idLower, modelQuotas) {
  if (!idLower) return false;
  const obs = modelQuotas instanceof Map ? modelQuotas.get(idLower) : null;
  const hasExplicitPositiveQuota = Boolean(obs && typeof obs.pct === 'number' && obs.pct > 0);
  if (/-xhigh\b|claude-opus|gemini-4-neon|orchestrator/i.test(idLower)) {
    return hasExplicitPositiveQuota;
  }
  return /gemini|claude-sonnet/i.test(idLower);
}

function filterSeedModelsByPlanTier(seeds, planTier, modelQuotas) {
  const tier = normalizePlanTier(planTier, null);
  if (!tier) return seeds;
  if (tier === 'FREE') {
    const hasModelQuotas = modelQuotas instanceof Map && modelQuotas.size > 0;
    return seeds.filter((s) => {
      const key = String(s.id || '').trim().toLowerCase();
      if (!isFreeTierAllowedAgModelId(key)) return false;
      if (hasModelQuotas && !modelQuotas.has(key)) return false;
      return true;
    });
  }
  if (tier === 'PRO') {
    return seeds.filter((s) => isProTierAllowedAgModelId(String(s.id || '').trim().toLowerCase(), modelQuotas));
  }
  return seeds;
}

function buildCockpitAccountModels(cockpitAcc, baseNativeModels = []) {
  if (!cockpitAcc || cockpitAcc.disabled || cockpitAcc.readyState === 'needs_verification') return [];
  const tier = normalizePlanTier(cockpitAcc.planTier, null);
  const buckets = cockpitAcc.buckets || {};
  const modelQuotas = cockpitAcc.modelQuotas instanceof Map ? cockpitAcc.modelQuotas : new Map();

  const mergedSeeds = [];
  const seenIds = new Set();
  const pushSeed = (id, displayName, provider) => {
    if (!id) return;
    const cleanList = sanitizeModelsList([{ id, displayName }]);
    if (!cleanList.length) return;
    const key = String(id).trim().toLowerCase();
    if (!key || seenIds.has(key)) return;
    seenIds.add(key);
    mergedSeeds.push({
      id: String(id).trim(),
      displayName: displayName || id,
      provider: provider || providerOf(id),
    });
  };

  if (tier === 'FREE') {
    if (modelQuotas.size > 0) {
      for (const [id, obs] of modelQuotas.entries()) {
        pushSeed(obs.id || id, obs.displayName || id, providerOf(id));
      }
    } else {
      for (const def of AG_FREE_MODELS) pushSeed(def.id, def.displayName, def.provider);
    }
  } else if (tier === 'PRO') {
    for (const m of Array.isArray(baseNativeModels) ? baseNativeModels : []) {
      pushSeed(m.id, m.displayName || m.id, m.provider);
    }
    for (const def of AG_PRO_MODELS) pushSeed(def.id, def.displayName, def.provider);
    for (const [id, obs] of modelQuotas.entries()) {
      pushSeed(obs.id || id, obs.displayName || id, providerOf(id));
    }
  } else if (tier === 'ULTRA') {
    for (const m of Array.isArray(baseNativeModels) ? baseNativeModels : []) {
      pushSeed(m.id, m.displayName || m.id, m.provider);
    }
    for (const def of AG_ULTRA_MODELS) pushSeed(def.id, def.displayName, def.provider);
    for (const [id, obs] of modelQuotas.entries()) {
      pushSeed(obs.id || id, obs.displayName || id, providerOf(id));
    }
  } else {
    for (const m of Array.isArray(baseNativeModels) ? baseNativeModels : []) {
      pushSeed(m.id, m.displayName || m.id, m.provider);
    }
    for (const [id, obs] of modelQuotas.entries()) {
      pushSeed(obs.id || id, obs.displayName || id, providerOf(id));
    }
    if (!mergedSeeds.length) {
      for (const def of DEFAULT_AG_MODELS) pushSeed(def.id, def.displayName, def.provider);
    }
  }

  const planFiltered = filterSeedModelsByPlanTier(mergedSeeds, tier, modelQuotas);

  return planFiltered.map((seed) => {
    const key = String(seed.id).toLowerCase();
    const obs = modelQuotas.get(key) || null;
    const isClaude = /claude|opus|sonnet/i.test(seed.id);
    const isGemini = /gemini|orchestrator/i.test(seed.id);

    let fiveHrPct = obs && obs.pct !== null ? obs.pct : null;
    let fiveHrReset = (obs && obs.resetAt) || null;
    let weeklyPct = null;
    let weeklyReset = null;

    if (isClaude) {
      const claudeWeeklyZero = Boolean(buckets.claudeBlocked || (buckets.cwPct !== null && buckets.cwPct !== undefined && buckets.cwPct <= 0));
      if (claudeWeeklyZero) {
        fiveHrPct = 0;
        fiveHrReset = null;
        weeklyPct = 0;
      } else {
        if (fiveHrPct === null && buckets.c5Pct != null) fiveHrPct = buckets.c5Pct;
        if (!fiveHrReset && buckets.c5Iso) fiveHrReset = buckets.c5Iso;
        if (buckets.cwPct != null) weeklyPct = buckets.cwPct;
      }
      if (buckets.cwIso) weeklyReset = buckets.cwIso;
    } else if (isGemini) {
      if (fiveHrPct === null && buckets.g5Pct != null) fiveHrPct = buckets.g5Pct;
      if (!fiveHrReset && buckets.g5Iso) fiveHrReset = buckets.g5Iso;
      if (buckets.gwPct != null) weeklyPct = buckets.gwPct;
      if (buckets.gwIso) weeklyReset = buckets.gwIso;
    }

    return normalizeCatalogModel({
      id: seed.id,
      displayName: seed.displayName,
      provider: seed.provider,
      quotaRemaining: fiveHrPct !== null ? `${fiveHrPct}%` : null,
      quotaResets: fiveHrReset,
      weeklyRemaining: weeklyPct !== null ? `${weeklyPct}%` : null,
      weeklyResets: weeklyReset,
    });
  });
}

function buildLocalAgModelsForPlan(baseNativeModels, planTier) {
  const tier = normalizePlanTier(planTier, null);
  const cleanBase = sanitizeModelsList(Array.isArray(baseNativeModels) ? baseNativeModels : []);
  if (!tier) {
    return cleanBase.length ? cleanBase : DEFAULT_AG_MODELS.map((m) => makeNullQuotaModel(m.id, m.displayName, m.provider));
  }
  const byId = new Map();
  for (const m of cleanBase) {
    byId.set(String(m.id).toLowerCase(), normalizeCatalogModel(m));
  }
  if (tier === 'FREE') {
    const out = [];
    for (const m of cleanBase) {
      if (isFreeTierAllowedAgModelId(String(m.id).toLowerCase())) out.push(normalizeCatalogModel(m));
    }
    if (!out.length) {
      for (const def of AG_FREE_MODELS) out.push(makeNullQuotaModel(def.id, def.displayName, def.provider));
    }
    return out;
  }
  const defaults = tier === 'PRO' ? AG_PRO_MODELS : AG_ULTRA_MODELS;
  const gemSample = cleanBase.find((m) => /gemini|orchestrator/i.test(m.id) && (m.quotaRemaining != null || m.weeklyRemaining != null)) || null;
  const claudeSample = cleanBase.find((m) => /claude|opus|sonnet/i.test(m.id) && (m.quotaRemaining != null || m.weeklyRemaining != null)) || null;

  for (const def of defaults) {
    const key = def.id.toLowerCase();
    if (!byId.has(key)) {
      const sample = /claude|opus|sonnet/i.test(def.id) ? claudeSample : gemSample;
      byId.set(
        key,
        normalizeCatalogModel({
          id: def.id,
          displayName: def.displayName,
          provider: def.provider,
          quotaRemaining: sample ? sample.quotaRemaining : null,
          quotaResets: sample ? sample.quotaResets : null,
          weeklyRemaining: sample ? sample.weeklyRemaining : null,
          weeklyResets: sample ? sample.weeklyResets : null,
        })
      );
    }
  }
  const merged = [...byId.values()];
  return filterSeedModelsByPlanTier(merged, tier, null);
}

function buildGptCodexModelsForPlan({
  planTier = 'PLUS',
  shortPct = null,
  shortResetAt = null,
  weeklyPct = null,
  weeklyResetAt = null,
  customModels = null,
} = {}) {
  const tier = normalizePlanTier(planTier, 'PLUS') || 'PLUS';
  const catalogForTier =
    tier === 'PRO' || tier === 'ULTRA'
      ? GPT_CODEX_MODELS_BY_TIER.PRO
      : tier === 'FREE'
      ? GPT_CODEX_MODELS_BY_TIER.FREE
      : GPT_CODEX_MODELS_BY_TIER.PLUS;

  const baseList =
    Array.isArray(customModels) && customModels.length > 0
      ? sanitizeModelsList(customModels).map((m) =>
          typeof m === 'string'
            ? { id: m, displayName: m, provider: 'gpt' }
            : { id: m.id, displayName: m.displayName || m.id, provider: 'gpt' }
        )
      : catalogForTier;

  const hasShort = shortPct !== null && shortPct !== undefined;
  const hasWeekly = weeklyPct !== null && weeklyPct !== undefined;

  return baseList.map((m) =>
    normalizeCatalogModel({
      id: m.id,
      displayName: m.displayName || m.id,
      provider: 'gpt',
      quotaRemaining: hasShort ? `${shortPct}%` : null,
      quotaResets: shortResetAt || null,
      weeklyRemaining: hasWeekly ? `${weeklyPct}%` : null,
      weeklyResets: weeklyResetAt || null,
    })
  );
}

function buildAccountKey(rawNick, provider) {
  if (typeof rawNick.accountKey === 'string' && rawNick.accountKey.trim()) {
    return rawNick.accountKey.trim();
  }
  const ckId = rawNick.cockpitAccountId ? String(rawNick.cockpitAccountId).trim() : '';
  if (ckId) {
    const isCodex = provider === 'gpt' || rawNick.authMode === 'codex-home' || rawNick.authMode === 'codex-default';
    return `${isCodex ? 'ck:cx:' : 'ck:ag:'}${ckId}`;
  }
  return `local:${String(rawNick.id || '').trim()}`;
}

function buildAliasIds(rawNick, provider) {
  const aliases = new Set();
  if (Array.isArray(rawNick.aliasIds)) {
    for (const al of rawNick.aliasIds) {
      if (typeof al === 'string' && al.trim() && al.trim() !== String(rawNick.id || '').trim()) {
        aliases.add(al.trim());
      }
    }
  }
  const ckId = rawNick.cockpitAccountId ? String(rawNick.cockpitAccountId).trim() : '';
  if (ckId) {
    const isCodex = provider === 'gpt' || rawNick.authMode === 'codex-home' || rawNick.authMode === 'codex-default';
    const ckAlias = cockpitNickId(isCodex ? 'cx-ck' : 'ag-ck', ckId);
    if (ckAlias && ckAlias !== String(rawNick.id || '').trim()) {
      aliases.add(ckAlias);
    }
  }
  return [...aliases];
}

function finalizeCatalogNick(rawNick) {
  const disabled = Boolean(rawNick.disabled);
  const isNeedsVerify = rawNick.readyState === 'needs_verification';
  const models = disabled || isNeedsVerify ? [] : Array.isArray(rawNick.models) ? rawNick.models : [];
  const rawAvail = disabled || isNeedsVerify ? [] : Array.isArray(rawNick.availableModels) ? rawNick.availableModels : [];
  const canPin = disabled || isNeedsVerify ? false : Boolean(rawNick.canPin);
  const loggedIn = disabled || isNeedsVerify ? false : Boolean(rawNick.loggedIn);
  const authMode = rawNick.authMode || 'ag-default';
  const provider = normalizeProvider(rawNick.provider) || (authMode.startsWith('codex-') ? 'gpt' : 'antigravity');
  const emailMismatch = Boolean(rawNick.emailMismatch);
  const dupProfile = Boolean(rawNick.dupProfile);

  let readyState = disabled ? 'offline' : rawNick.readyState || null;
  if (!readyState) {
    if (!loggedIn) {
      readyState = 'offline';
    } else if (models.length > 0 && rawAvail.length === 0 && canPin) {
      readyState = 'exhausted';
    } else if (canPin) {
      readyState = 'ready';
    } else {
      readyState = 'offline';
    }
  }

  const cockpitReady =
    disabled || readyState !== 'ready'
      ? false
      : rawNick.cockpitReady !== undefined
      ? Boolean(rawNick.cockpitReady)
      : Boolean((rawNick.source === 'cockpit' || rawNick.cockpitAccountId) && readyState === 'ready');

  const canSwitchAndPin =
    rawNick.canSwitchAndPin !== undefined
      ? Boolean(rawNick.canSwitchAndPin && !disabled && readyState === 'ready' && !emailMismatch && !dupProfile)
      : Boolean(
          !disabled &&
            readyState === 'ready' &&
            provider === 'antigravity' &&
            cockpitReady &&
            !emailMismatch &&
            !dupProfile
        );

  const cockpitAccountId = rawNick.cockpitAccountId || null;
  const canAutoSeedWindow = Boolean(
    provider === 'antigravity' &&
      cockpitAccountId &&
      cockpitReady &&
      !disabled &&
      readyState === 'ready' &&
      !emailMismatch &&
      !dupProfile
  );

  const availableModels =
    readyState === 'ready' && (canPin || canSwitchAndPin || canAutoSeedWindow)
      ? rawAvail.length > 0
        ? rawAvail
        : filterNickAvailableModels(models)
      : [];

  if (readyState === 'ready' && models.length > 0 && availableModels.length === 0 && (canPin || canSwitchAndPin)) {
    readyState = 'exhausted';
  }

  const effectiveCanSwitch = readyState === 'ready' ? canSwitchAndPin : false;
  const effectiveCanAutoSeed = readyState === 'ready' ? canAutoSeedWindow : false;
  const isReady = Boolean(!disabled && readyState === 'ready' && ((canPin && loggedIn) || effectiveCanSwitch));
  const canActivate =
    rawNick.canActivate !== undefined
      ? Boolean(rawNick.canActivate)
      : Boolean(
          !disabled &&
            (cockpitAccountId ||
              authMode === 'codex-home' ||
              authMode === 'ag-default' ||
              authMode === 'codex-default')
        );

  const verifyUrl = readyState === 'needs_verification' ? VERIFY_GOOGLE_URL : null;
  const quotaGrid = Array.isArray(rawNick.quotaGrid) ? rawNick.quotaGrid : null;

  const readyQuotaPct =
    typeof rawNick.readyQuotaPct === 'number' && Number.isFinite(rawNick.readyQuotaPct)
      ? Math.max(0, Math.min(100, Math.round(rawNick.readyQuotaPct)))
      : computeReadyQuotaPct({
          readyState,
          disabled,
          isReady,
          canSwitchAndPin: effectiveCanSwitch,
          quotaGrid,
          availableModels,
          models,
        });

  let totalQuotaScore = -1;
  if (isReady || cockpitReady) {
    if (quotaGrid && quotaGrid.some((c) => c && typeof c.pct === 'number' && Number.isFinite(c.pct))) {
      totalQuotaScore = quotaGrid.reduce((sum, c) => sum + (c && typeof c.pct === 'number' && Number.isFinite(c.pct) ? c.pct : 0), 0);
    } else {
      const scorePool = isReady ? availableModels : models;
      totalQuotaScore = scorePool.length * 25;
    }
  }

  const source =
    rawNick.source ||
    (cockpitAccountId ? 'cockpit' : rawNick.builtIn ? 'local' : 'saved');

  return {
    ...rawNick,
    accountKey: buildAccountKey(rawNick, provider),
    aliasIds: buildAliasIds(rawNick, provider),
    provider,
    authMode,
    email: rawNick.email || null,
    accountName: rawNick.accountName || null,
    source,
    cockpitAccountId,
    planTier: rawNick.planTier ? normalizePlanTier(rawNick.planTier) : null,
    isCurrent: Boolean(!disabled && rawNick.isCurrent),
    disabled,
    emailMismatch,
    dupProfile,
    readyState,
    cockpitReady: readyState === 'ready' ? cockpitReady : false,
    canAutoSeedWindow: effectiveCanAutoSeed,
    isReady,
    canActivate,
    canSwitchAndPin: effectiveCanSwitch,
    readyQuotaPct,
    verifyUrl,
    quotaGrid,
    totalQuotaScore,
    lastSwitchedAt: rawNick.lastSwitchedAt || null,
    lastRefreshedAt: rawNick.lastRefreshedAt || rawNick.capturedAt || null,
    loggedIn,
    canPin: readyState === 'ready' ? canPin : false,
    models,
    availableModels: readyState === 'ready' ? availableModels : [],
  };
}

/**
 * Collapse duplicate label / canonical ID variants returned by local LS `clientModelConfigs`
 * or Cockpit observations into clean canonical model quota entries.
 */
function collapseLocalQuotaVariants(modelsOrConfigs) {
  if (!Array.isArray(modelsOrConfigs) || !modelsOrConfigs.length) return [];
  const byKey = new Map();

  for (const item of modelsOrConfigs) {
    if (!item || typeof item !== 'object') continue;
    const rawId =
      item.id ||
      item.modelId ||
      (item.modelOrAlias && (item.modelOrAlias.model || item.modelOrAlias.alias)) ||
      item.model ||
      '';
    const label = String(item.displayName || item.label || rawId || '').trim();
    const labelSlug = label
      .toLowerCase()
      .replace(/\((low|medium|high|xhigh)\)/g, '$1')
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const idSeed = String(rawId || labelSlug).trim();
    if (!idSeed) continue;

    const canonicalFromId = canonicalizeCockpitModelMetric(idSeed) || idSeed.toLowerCase();
    const cleanModels = sanitizeModelsList([{ id: canonicalFromId, displayName: label || canonicalFromId }]);
    if (!cleanModels.length) continue;

    const normLabelKey = label ? label.toLowerCase().replace(/\s+/g, ' ') : canonicalFromId;
    const dedupeKey = canonicalFromId || normLabelKey;

    let pct = null;
    if (item.quotaInfo && typeof item.quotaInfo.remainingFraction === 'number' && Number.isFinite(item.quotaInfo.remainingFraction)) {
      pct = Math.max(0, Math.min(100, Math.round(item.quotaInfo.remainingFraction * 100)));
    } else if (typeof item.quotaPercent === 'number' && Number.isFinite(item.quotaPercent)) {
      pct = Math.max(0, Math.min(100, Math.round(item.quotaPercent)));
    } else if (typeof item.pct === 'number' && Number.isFinite(item.pct)) {
      pct = Math.max(0, Math.min(100, Math.round(item.pct)));
    } else if (item.quotaRemaining != null) {
      pct = parsePctValue(item.quotaRemaining);
    }

    const resetIso = toIsoTimestamp(
      (item.quotaInfo && item.quotaInfo.resetTime) || item.quotaResets || item.resetAt || item.resetTime || null
    );
    const weeklyPct =
      typeof item.weeklyPercent === 'number' && Number.isFinite(item.weeklyPercent)
        ? Math.max(0, Math.min(100, Math.round(item.weeklyPercent)))
        : item.weeklyRemaining != null
        ? parsePctValue(item.weeklyRemaining)
        : null;
    const weeklyResetIso = toIsoTimestamp(item.weeklyResets || null);

    const normalized = normalizeCatalogModel({
      id: canonicalFromId,
      displayName: label || canonicalFromId,
      provider: item.provider || providerOf(canonicalFromId),
      quotaRemaining: pct !== null ? `${pct}%` : null,
      quotaPercent: pct,
      quotaResets: resetIso,
      weeklyRemaining: weeklyPct !== null ? `${weeklyPct}%` : null,
      weeklyPercent: weeklyPct,
      weeklyResets: weeklyResetIso,
    });

    // Also check if an existing entry has the exact same human label (variant ID)
    let targetKey = dedupeKey;
    if (!byKey.has(targetKey) && normLabelKey) {
      for (const [k, existing] of byKey.entries()) {
        const exLabel = String(existing.displayName || '').trim().toLowerCase().replace(/\s+/g, ' ');
        if (exLabel === normLabelKey) {
          targetKey = k;
          break;
        }
      }
    }

    const prev = byKey.get(targetKey);
    if (!prev) {
      byKey.set(targetKey, normalized);
    } else {
      const mergedPct =
        prev.quotaPercent !== null && normalized.quotaPercent !== null
          ? Math.min(prev.quotaPercent, normalized.quotaPercent)
          : normalized.quotaPercent !== null
          ? normalized.quotaPercent
          : prev.quotaPercent;
      const mergedWeeklyPct =
        prev.weeklyPercent !== null && normalized.weeklyPercent !== null
          ? Math.min(prev.weeklyPercent, normalized.weeklyPercent)
          : normalized.weeklyPercent !== null
          ? normalized.weeklyPercent
          : prev.weeklyPercent;
      const preferNewId = canonicalFromId === targetKey || prev.id.includes('(');
      byKey.set(targetKey, {
        ...prev,
        id: preferNewId ? normalized.id : prev.id,
        displayName: prev.displayName.length >= normalized.displayName.length ? prev.displayName : normalized.displayName,
        quotaRemaining: mergedPct !== null ? `${mergedPct}%` : null,
        quotaPercent: mergedPct,
        quotaResets: normalized.quotaResets || prev.quotaResets,
        weeklyRemaining: mergedWeeklyPct !== null ? `${mergedWeeklyPct}%` : null,
        weeklyPercent: mergedWeeklyPct,
        weeklyResets: normalized.weeklyResets || prev.weeklyResets,
      });
    }
  }

  return [...byKey.values()];
}

function normalizeLiveLsSnapshot(rawSnap, fallbackKey = null) {
  if (!rawSnap || typeof rawSnap !== 'object') return null;
  const userStatus = rawSnap.userStatus && typeof rawSnap.userStatus === 'object' ? rawSnap.userStatus : rawSnap;
  const email = sanitizeEmail(rawSnap.email || userStatus.email || (fallbackKey && String(fallbackKey).includes('@') ? fallbackKey : null));
  const tierRaw =
    rawSnap.planTier ||
    userStatus.planTier ||
    (userStatus.userTier && (userStatus.userTier.id || userStatus.userTier.name)) ||
    (userStatus.planStatus && userStatus.planStatus.planInfo && (userStatus.planStatus.planInfo.teamsTier || userStatus.planStatus.planInfo.planName)) ||
    null;
  const planTier = tierRaw ? normalizePlanTier(tierRaw) : null;
  const cascade =
    rawSnap.cascadeModelConfigData ||
    userStatus.cascadeModelConfigData ||
    null;
  const rawConfigs = Array.isArray(cascade && cascade.clientModelConfigs)
    ? cascade.clientModelConfigs
    : Array.isArray(rawSnap.models)
    ? rawSnap.models
    : [];
  const collapsedModels = collapseLocalQuotaVariants(rawConfigs);
  return {
    email,
    nickId: rawSnap.nickId || null,
    accountId: rawSnap.accountId || rawSnap.cockpitAccountId || null,
    planTier,
    models: collapsedModels,
  };
}

/**
 * Merge live Antigravity Language Server `userStatus` snapshots into resolved nicks,
 * updating `planTier`, model quotas (preserving existing weekly buckets), `quotaGrid`, and `readyQuotaPct`.
 */
function mergeLiveLsQuotas(nicks, liveLsSnapshots) {
  if (!Array.isArray(nicks)) return [];
  const snapshots = [];
  if (liveLsSnapshots instanceof Map) {
    for (const [k, v] of liveLsSnapshots.entries()) {
      const norm = normalizeLiveLsSnapshot(v, k);
      if (norm) snapshots.push(norm);
    }
  } else if (Array.isArray(liveLsSnapshots)) {
    for (const item of liveLsSnapshots) {
      const norm = normalizeLiveLsSnapshot(item);
      if (norm) snapshots.push(norm);
    }
  } else if (liveLsSnapshots && typeof liveLsSnapshots === 'object') {
    const norm = normalizeLiveLsSnapshot(liveLsSnapshots);
    if (norm) snapshots.push(norm);
  }
  if (!snapshots.length) return nicks;

  const nowIso = new Date().toISOString();

  return nicks.map((nick) => {
    if (!nick || typeof nick !== 'object' || nick.disabled) return nick;
    const nickEmail = nick.email ? String(nick.email).trim().toLowerCase() : '';
    const match = snapshots.find((s) => {
      if (s.nickId && s.nickId === nick.id) return true;
      if (s.accountId && nick.cockpitAccountId && s.accountId === nick.cockpitAccountId) return true;
      if (s.email && nickEmail && s.email.toLowerCase() === nickEmail) return true;
      return false;
    });
    if (!match) return nick;

    const existingById = new Map();
    for (const m of Array.isArray(nick.models) ? nick.models : []) {
      if (m && m.id) existingById.set(String(m.id).toLowerCase(), m);
    }

    const oldGridByKey = new Map(
      (Array.isArray(nick.quotaGrid) ? nick.quotaGrid : [])
        .filter((c) => c && c.key)
        .map((c) => [c.key, c])
    );

    const mergedById = new Map(existingById);
    for (const liveModel of match.models) {
      const key = String(liveModel.id).toLowerCase();
      const prev = existingById.get(key) || null;
      const claudeBlocked = Boolean(oldGridByKey.get('claude-5h') && oldGridByKey.get('claude-5h').blockedByWeekly);
      const isClaude = /claude|opus|sonnet/i.test(liveModel.id);

      let quotaPercent = liveModel.quotaPercent;
      let quotaRemaining = liveModel.quotaRemaining;
      let quotaResets = liveModel.quotaResets;
      const weeklyPercent = liveModel.weeklyPercent !== null ? liveModel.weeklyPercent : prev ? prev.weeklyPercent : null;
      const weeklyRemaining =
        weeklyPercent !== null ? `${weeklyPercent}%` : liveModel.weeklyRemaining || (prev ? prev.weeklyRemaining : null);
      const weeklyResets = liveModel.weeklyResets || (prev ? prev.weeklyResets : null);

      if (isClaude && (claudeBlocked || (weeklyPercent !== null && weeklyPercent <= 0))) {
        quotaPercent = 0;
        quotaRemaining = '0%';
        quotaResets = null;
      }

      mergedById.set(key, {
        ...(prev || {}),
        ...liveModel,
        quotaPercent,
        quotaRemaining,
        quotaResets,
        weeklyPercent,
        weeklyRemaining,
        weeklyResets,
      });
    }

    const mergedModels = [...mergedById.values()];
    const liveGrid = buildAgQuotaGridFromModels(match.models);
    const oldG5 = oldGridByKey.get('gemini-5h');
    const oldGw = oldGridByKey.get('gemini-weekly');
    const oldC5 = oldGridByKey.get('claude-5h');
    const oldCw = oldGridByKey.get('claude-weekly');
    const newGridByKey = new Map((liveGrid || []).map((c) => [c.key, c]));

    const g5Cell = newGridByKey.get('gemini-5h');
    const gwCell = newGridByKey.get('gemini-weekly');
    const c5Cell = newGridByKey.get('claude-5h');
    const cwCell = newGridByKey.get('claude-weekly');

    const mergedGrid =
      liveGrid || nick.quotaGrid
        ? buildAgQuotaGridCells({
            g5Pct: g5Cell && g5Cell.pct !== null ? g5Cell.pct : oldG5 ? oldG5.pct : null,
            g5Iso: (g5Cell && g5Cell.resetAt) || (oldG5 && oldG5.resetAt) || null,
            gwPct: gwCell && gwCell.pct !== null ? gwCell.pct : oldGw ? oldGw.pct : null,
            gwIso: (gwCell && gwCell.resetAt) || (oldGw && oldGw.resetAt) || null,
            c5Pct: c5Cell && c5Cell.pct !== null ? c5Cell.pct : oldC5 ? oldC5.pct : null,
            c5Iso: (c5Cell && c5Cell.resetAt) || (oldC5 && oldC5.resetAt) || null,
            cwPct: cwCell && cwCell.pct !== null ? cwCell.pct : oldCw ? oldCw.pct : null,
            cwIso: (cwCell && cwCell.resetAt) || (oldCw && oldCw.resetAt) || null,
          })
        : null;

    const planTier = match.planTier || nick.planTier || null;
    const avail = filterNickAvailableModels(mergedModels);
    const readyState =
      nick.readyState === 'needs_verification'
        ? 'needs_verification'
        : mergedModels.length > 0 && avail.length === 0
        ? 'exhausted'
        : 'ready';

    return finalizeCatalogNick({
      ...nick,
      planTier,
      readyState,
      quotaGrid: mergedGrid,
      models: mergedModels,
      availableModels: avail,
      lastRefreshedAt: nowIso,
      readyQuotaPct: undefined,
    });
  });
}

function defaultRun(file, args, timeoutMs = 15000, extraEnv = null) {
  return new Promise((resolve) => {
    const env = extraEnv ? { ...process.env, ...extraEnv } : process.env;
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err && typeof err.code === 'number' ? err.code : err ? -1 : 0,
        error: err ? redactSecrets(err.message) : null,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

async function defaultAppSignedIn(appDirName) {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const file =
    appDirName && path.isAbsolute(appDirName) && appDirName.endsWith('.vscdb')
      ? appDirName
      : path.join(appData, String(appDirName || ''), 'User', 'globalStorage', 'state.vscdb');
  const needle = Buffer.from('antigravityUnifiedStateSync.oauthToken', 'utf8');
  let fh = null;
  try {
    fh = await fs.promises.open(file, 'r');
    const buf = Buffer.allocUnsafe(64 + 64 * 1024);
    let carry = 0;
    let position = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, carry, 64 * 1024, position);
      if (bytesRead <= 0) break;
      const slice = buf.subarray(0, carry + bytesRead);
      if (slice.includes(needle)) return true;
      position += bytesRead;
      const nextCarry = Math.min(64, slice.length);
      slice.copy(buf, 0, slice.length - nextCarry, slice.length);
      carry = nextCarry;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

function defaultReadVscdbAccountMeta(vscdbFile) {
  if (!vscdbFile || typeof vscdbFile !== 'string') return null;
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const target = fs.existsSync(vscdbFile)
    ? vscdbFile
    : path.join(appData, String(vscdbFile || ''), 'User', 'globalStorage', 'state.vscdb');
  return withReadOnlySqlite(target, (db) => {
    const row = db.prepare("SELECT value FROM ItemTable WHERE key = 'antigravityAuthStatus'").get();
    if (!row || row.value == null) return null;
    const v = row.value;
    const rawText = Buffer.isBuffer(v) || v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : String(v || '');
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object') return null;
    const email = typeof parsed.email === 'string' && parsed.email.trim() ? parsed.email.trim() : null;
    const name = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : null;
    const protoB64 = typeof parsed.userStatusProtoBinaryBase64 === 'string' ? parsed.userStatusProtoBinaryBase64 : '';
    let planTier = null;
    if (protoB64) {
      const protoLatin1 = Buffer.from(protoB64, 'base64').toString('latin1');
      if (/g1-ultra-tier|google ai ultra/i.test(protoLatin1)) planTier = 'ULTRA';
      else if (/g1-pro-tier|google ai pro|standard-tier/i.test(protoLatin1)) planTier = 'PRO';
      else if (/free-tier/i.test(protoLatin1)) planTier = 'FREE';
    }
    if (!email && !name && !planTier) return null;
    return { email, name, planTier };
  });
}

function defaultDataDir() {
  return process.env.AGY_TEAM_DATA || path.join(os.homedir(), '.agy-team');
}

function defaultNickProfileDir(nickId, dataDir) {
  const nicksRoot = path.resolve(dataDir, 'nicks');
  const dir = path.join(nicksRoot, String(nickId || '').trim());
  verifySafeNickPath(nicksRoot, dir);
  return dir;
}

function isCodexLoginText(text) {
  return /logged in/i.test(text) && !/not logged in/i.test(text);
}

function applyQuotaToNativeModels(baseModels, quota, clearWhenMissing = false) {
  if (!quota || !quota.ok) {
    if (!clearWhenMissing) return baseModels;
    return baseModels.map((m) => makeNullQuotaModel(m.id, m.displayName, m.provider));
  }
  const groups = Array.isArray(quota.groups) ? quota.groups : [];
  const pick = (re) => {
    const g = groups.find((x) => re.test(x.name));
    if (!g) return null;
    return {
      b5: g.buckets.find((b) => b.window === '5h') || null,
      bw: g.buckets.find((b) => b.window === 'weekly') || null,
    };
  };
  const gem = pick(/gemini/i);
  const third = pick(/claude|gpt/i);
  return baseModels.map((m) => {
    const q = /claude|opus|sonnet/i.test(m.id) ? third : /gemini|orchestrator/i.test(m.id) ? gem : null;
    return normalizeCatalogModel({
      id: m.id,
      displayName: m.displayName,
      provider: m.provider,
      quotaRemaining: q && q.b5 ? q.b5.pct : null,
      quotaResets: q && q.b5 ? q.b5.resetTime : null,
      weeklyRemaining: q && q.bw ? q.bw.pct : null,
      weeklyResets: q && q.bw ? q.bw.resetTime : null,
    });
  });
}

/**
 * Resolve the unified multi-provider Nick Catalog (`ag-default`, `codex-default`,
 * Cockpit `ag-ck-*`/`cx-ck-*` accounts, and custom saved profiles).
 */
async function resolveNickCatalog(savedNicks = [], modelsPayload = null, options = {}) {
  const dataDir = options.dataDir || defaultDataDir();
  const appSignedInFn = typeof options.appSignedIn === 'function' ? options.appSignedIn : defaultAppSignedIn;
  const readVscdbMetaFn = typeof options.readVscdbAccountMeta === 'function' ? options.readVscdbAccountMeta : defaultReadVscdbAccountMeta;
  const runFn = typeof options.run === 'function' ? options.run : defaultRun;
  const agyOauthTokenPath =
    options.agyOauthTokenPath || path.join(HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
  const nick2Root = options.nick2Root || '';
  const resolveCodexBinFn = typeof options.resolveCodexBin === 'function' ? options.resolveCodexBin : () => null;

  const hasExplicitCockpitDir = Object.prototype.hasOwnProperty.call(options, 'cockpitDir') && options.cockpitDir !== undefined;
  const isSelftestDemo = !hasExplicitCockpitDir && process.env.AGY_SELFTEST_DEMO_ACCOUNTS === '1';
  const shouldReadCockpit = isSelftestDemo || hasExplicitCockpitDir || modelsPayload === null || modelsPayload === undefined;

  let liveAccounts = options.liveAccounts || null;
  if (shouldReadCockpit && !isSelftestDemo && !liveAccounts) {
    liveAccounts = await cockpitClient.getAccounts(options);
  }
  const cockpitData = shouldReadCockpit ? readCockpitOverview({ ...options, liveAccounts }) : null;

  let rawSavedList = [];
  if (savedNicks === null) {
    if (typeof options.loadNicks === 'function') rawSavedList = options.loadNicks();
    else {
      try {
        const json = JSON.parse(fs.readFileSync(path.join(dataDir, 'nicks.json'), 'utf8'));
        rawSavedList = Array.isArray(json) ? json : Array.isArray(json && json.nicks) ? json.nicks : [];
      } catch {
        rawSavedList = [];
      }
    }
  } else if (Array.isArray(savedNicks)) {
    rawSavedList = savedNicks;
  }

  const sanitizedSaved = sanitizeNicksList(rawSavedList);
  const savedList = isSelftestDemo
    ? sanitizedSaved.filter((n) => !n || !n.email || /@example\.(?:com|org)$/i.test(String(n.email)))
    : sanitizedSaved;
  const savedById = new Map(savedList.filter((n) => n && n.id).map((n) => [n.id, n]));

  let capturedAt = null;
  let allModels = [];
  if (modelsPayload !== null && modelsPayload !== undefined) {
    const rawArr = Array.isArray(modelsPayload) ? modelsPayload : Array.isArray(modelsPayload.models) ? modelsPayload.models : [];
    capturedAt = !Array.isArray(modelsPayload) && modelsPayload.capturedAt ? modelsPayload.capturedAt : null;
    allModels = sanitizeModelsList(rawArr).map(normalizeCatalogModel);
  } else if (typeof options.loadModels === 'function') {
    const loaded = options.loadModels();
    capturedAt = loaded.capturedAt || null;
    allModels = (loaded.models || []).map(normalizeCatalogModel);
  } else {
    try {
      const rawJson = JSON.parse(fs.readFileSync(path.join(dataDir, 'models.json'), 'utf8'));
      capturedAt = rawJson.capturedAt || null;
      allModels = sanitizeModelsList(rawJson.models || []).map(normalizeCatalogModel);
    } catch {
      allModels = [];
    }
  }

  const nativeAgModels = allModels.filter((m) => /gemini|orchestrator|claude|opus|sonnet/i.test(m.id));
  const demoProfileSignedIn = Boolean(isSelftestDemo);

  const agCockpitAccounts = cockpitData && cockpitData.antigravity && Array.isArray(cockpitData.antigravity.accounts) ? cockpitData.antigravity.accounts : [];
  const agCockpitCurrentId = cockpitData && cockpitData.antigravity ? cockpitData.antigravity.currentId : null;

  const cxCockpitAccounts = cockpitData && cockpitData.codex && Array.isArray(cockpitData.codex.accounts) ? cockpitData.codex.accounts : [];
  const cxCockpitCurrentId = cockpitData && cockpitData.codex ? cockpitData.codex.currentId : null;

  const [ideSigned, agentSigned, customAgDefaultSigned] = await Promise.all([
    typeof options.agDefaultLoggedIn === 'boolean'
      ? Promise.resolve(options.agDefaultLoggedIn)
      : isSelftestDemo
      ? Promise.resolve(true)
      : hasExplicitCockpitDir && !options.agDefaultVscdb
      ? Promise.resolve(false)
      : appSignedInFn('Antigravity IDE'),
    typeof options.agDefaultLoggedIn === 'boolean'
      ? Promise.resolve(options.agDefaultLoggedIn)
      : isSelftestDemo
      ? Promise.resolve(true)
      : hasExplicitCockpitDir && !options.agDefaultVscdb
      ? Promise.resolve(false)
      : appSignedInFn('Antigravity'),
    options.agDefaultVscdb ? appSignedInFn(options.agDefaultVscdb) : Promise.resolve(false),
  ]);

  const hasLiveCockpitWs = Boolean(liveAccounts && liveAccounts.source === 'ws');
  const hasValidCockpitCurrent = Boolean(
    agCockpitCurrentId && agCockpitAccounts.some((a) => a.accountId === agCockpitCurrentId && !a.disabled)
  );
  const agLoggedInBase =
    typeof options.agDefaultLoggedIn === 'boolean'
      ? options.agDefaultLoggedIn
      : isSelftestDemo
      ? true
      : options.agDefaultVscdb !== undefined
      ? Boolean(customAgDefaultSigned)
      : hasExplicitCockpitDir
      ? hasValidCockpitCurrent
      : Boolean(fs.existsSync(agyOauthTokenPath) || ideSigned || agentSigned || (hasLiveCockpitWs && hasValidCockpitCurrent));

  let localAgMeta = null;
  if (options.agDefaultVscdb !== undefined) {
    localAgMeta = options.agDefaultVscdb ? readVscdbMetaFn(options.agDefaultVscdb) : null;
  } else if (shouldReadCockpit && !isSelftestDemo && !hasExplicitCockpitDir) {
    localAgMeta = readVscdbMetaFn('Antigravity') || readVscdbMetaFn('Antigravity IDE');
  }

  let cockpitCurrentJsonId = null;
  let cockpitCurrentJsonEmail = null;
  if (options.agDefaultVscdb === undefined && cockpitData && cockpitData.cockpitDir) {
    const curJson = cockpitClient.readCurrentAccountJsonMeta(cockpitData.cockpitDir);
    cockpitCurrentJsonId = curJson.accountId || null;
    cockpitCurrentJsonEmail = curJson.email ? curJson.email.trim().toLowerCase() : null;
  }

  let agCurrentCockpit = null;
  if (agCockpitAccounts.length > 0 && agLoggedInBase) {
    if (options.agDefaultVscdb !== undefined && localAgMeta && localAgMeta.email) {
      const targetEmail = localAgMeta.email.trim().toLowerCase();
      agCurrentCockpit = agCockpitAccounts.find((a) => !a.disabled && a.email && a.email.trim().toLowerCase() === targetEmail) || null;
    } else {
      if (hasLiveCockpitWs && agCockpitCurrentId) {
        agCurrentCockpit =
          agCockpitAccounts.find((a) => !a.disabled && a.isCurrent) ||
          agCockpitAccounts.find((a) => !a.disabled && a.accountId === agCockpitCurrentId) ||
          null;
      }
      if (!agCurrentCockpit && cockpitCurrentJsonId) {
        agCurrentCockpit = agCockpitAccounts.find((a) => !a.disabled && a.accountId === cockpitCurrentJsonId) || null;
      }
      if (!agCurrentCockpit && cockpitCurrentJsonEmail) {
        agCurrentCockpit =
          agCockpitAccounts.find((a) => !a.disabled && a.email && a.email.trim().toLowerCase() === cockpitCurrentJsonEmail) || null;
      }
      if (!agCurrentCockpit && agCockpitCurrentId) {
        agCurrentCockpit =
          agCockpitAccounts.find((a) => !a.disabled && a.isCurrent) ||
          agCockpitAccounts.find((a) => !a.disabled && a.accountId === agCockpitCurrentId) ||
          null;
      }
      if (!agCurrentCockpit && localAgMeta && localAgMeta.email) {
        const targetEmail = localAgMeta.email.trim().toLowerCase();
        agCurrentCockpit = agCockpitAccounts.find((a) => !a.disabled && a.email && a.email.trim().toLowerCase() === targetEmail) || null;
      }
    }
  }
  const otherAgCockpit = agCockpitAccounts.filter((a) => a !== agCurrentCockpit);
  const matchedCockpitAgIds = new Set(agCurrentCockpit ? [agCurrentCockpit.accountId] : []);

  const catalog = [];
  const seenIds = new Set();

  // 1. Default Antigravity profile (Slot #1)
  const legacyAgDefault = savedList.find((n) => n && n.id !== 'ag-default' && n.authMode === 'ag-default');
  if (legacyAgDefault) seenIds.add(legacyAgDefault.id);
  const savedAgDefault = savedById.get('ag-default') || legacyAgDefault;
  seenIds.add('ag-default');

  if (agCurrentCockpit) {
    const isNeedsVerify = agCurrentCockpit.readyState === 'needs_verification';
    const isDisabled = Boolean(agCurrentCockpit.disabled);
    const resolvedPlan = agCurrentCockpit.planTier || (localAgMeta && localAgMeta.planTier) || null;
    const agDefaultModels =
      isNeedsVerify || isDisabled
        ? []
        : buildCockpitAccountModels({ ...agCurrentCockpit, planTier: resolvedPlan }, nativeAgModels);
    const agLoggedIn = isNeedsVerify || isDisabled ? false : agLoggedInBase;
    const avail = agLoggedIn ? filterNickAvailableModels(agDefaultModels) : [];
    const readyState = isDisabled
      ? 'offline'
      : isNeedsVerify
      ? 'needs_verification'
      : !agLoggedIn
      ? 'offline'
      : agCurrentCockpit.readyState === 'exhausted' || (agDefaultModels.length > 0 && avail.length === 0)
      ? 'exhausted'
      : 'ready';
    const canPin = agLoggedIn && readyState === 'ready';

    const currentCkAliasId = cockpitNickId('ag-ck', agCurrentCockpit.accountId);
    catalog.push({
      id: 'ag-default',
      aliasIds: currentCkAliasId ? [currentCkAliasId] : [],
      label: (savedAgDefault && savedAgDefault.label) || 'Antigravity #1 (Chính)',
      provider: 'antigravity',
      authMode: 'ag-default',
      builtIn: true,
      profileDir: null,
      gcpProject: null,
      email: agCurrentCockpit.email || (localAgMeta && localAgMeta.email) || (savedAgDefault && savedAgDefault.email) || null,
      accountName: agCurrentCockpit.name || (localAgMeta && localAgMeta.name) || null,
      source: 'cockpit',
      cockpitAccountId: agCurrentCockpit.accountId,
      planTier: resolvedPlan,
      isCurrent: true,
      disabled: isDisabled,
      readyState,
      cockpitReady: readyState === 'ready',
      quotaGrid: agCurrentCockpit.quotaGrid,
      lastSwitchedAt: agCurrentCockpit.lastSwitchedAt,
      lastRefreshedAt: agCurrentCockpit.lastRefreshedAt || capturedAt,
      loggedIn: agLoggedIn,
      canPin,
      pinReason: isNeedsVerify ? 'Cần xác minh web trước khi dùng' : 'Phiên Antigravity mặc định (Acc #1)',
      capturedAt,
      models: agDefaultModels,
      availableModels: canPin ? avail : [],
    });
  } else {
    const fallbackAgGrid = buildAgQuotaGridFromModels(nativeAgModels);
    const inferredPlan =
      (localAgMeta && localAgMeta.planTier) ||
      (fallbackAgGrid && fallbackAgGrid.some((c) => c.key === 'claude-weekly' && c.pct !== null)
        ? 'ULTRA'
        : fallbackAgGrid
        ? 'PRO'
        : null);
    const localModels = buildLocalAgModelsForPlan(nativeAgModels, inferredPlan);
    const avail = agLoggedInBase ? filterNickAvailableModels(localModels) : [];

    catalog.push({
      id: 'ag-default',
      aliasIds: [],
      label: (savedAgDefault && savedAgDefault.label) || 'Antigravity #1 (Chính)',
      provider: 'antigravity',
      authMode: 'ag-default',
      builtIn: true,
      profileDir: null,
      gcpProject: null,
      email: (localAgMeta && localAgMeta.email) || (savedAgDefault && savedAgDefault.email) || null,
      accountName: (localAgMeta && localAgMeta.name) || null,
      source: 'local',
      cockpitAccountId: null,
      planTier: inferredPlan,
      isCurrent: Boolean(agLoggedInBase),
      cockpitReady: false,
      quotaGrid: fallbackAgGrid,
      lastSwitchedAt: null,
      lastRefreshedAt: capturedAt,
      loggedIn: agLoggedInBase,
      canPin: agLoggedInBase,
      pinReason: 'Phiên Antigravity mặc định (Acc #1)',
      capturedAt,
      models: localModels,
      availableModels: avail,
    });
  }

  // 2. Default GPT · Codex profile (Slot #1: ~/.codex)
  const codexExe = options.codexExe !== undefined ? options.codexExe : isSelftestDemo || hasExplicitCockpitDir ? null : resolveCodexBinFn();
  const legacyCodexDefault = savedList.find((n) => n && n.id !== 'codex-default' && n.authMode === 'codex-default');
  if (legacyCodexDefault) seenIds.add(legacyCodexDefault.id);

  let cxDefaultLogged = false;
  if (typeof options.codexDefaultLoggedIn === 'boolean') {
    cxDefaultLogged = options.codexDefaultLoggedIn;
  } else if (isSelftestDemo) {
    cxDefaultLogged = true;
  } else if (options.codexDefaultAuthFile !== undefined) {
    cxDefaultLogged = Boolean(options.codexDefaultAuthFile && fs.existsSync(options.codexDefaultAuthFile));
  } else if (codexExe) {
    const lr = await runFn(codexExe, ['login', 'status'], 10000);
    cxDefaultLogged = lr.ok && isCodexLoginText(`${lr.stdout}\n${lr.stderr}`);
  } else if (!hasExplicitCockpitDir) {
    cxDefaultLogged = fs.existsSync(path.join(HOME, '.codex', 'auth.json'));
  }

  let localCxMeta = { email: null, planTier: null };
  if (options.codexDefaultAuthFile !== undefined) {
    localCxMeta = options.codexDefaultAuthFile ? codexManager.readCodexAuthMeta(options.codexDefaultAuthFile) : { email: null, planTier: null };
  } else if (shouldReadCockpit && !isSelftestDemo && !hasExplicitCockpitDir) {
    localCxMeta = codexManager.readCodexAuthMeta(path.join(HOME, '.codex', 'auth.json'));
  }
  const localCxEmail = localCxMeta.email;

  let cxCurrentCockpit = null;
  if (cxCockpitAccounts.length > 0 && cxDefaultLogged) {
    if (localCxEmail) {
      const targetCxEmail = localCxEmail.trim().toLowerCase();
      cxCurrentCockpit = cxCockpitAccounts.find((a) => a.email && a.email.trim().toLowerCase() === targetCxEmail) || null;
    } else if (cxCockpitCurrentId) {
      cxCurrentCockpit = cxCockpitAccounts.find((a) => a.accountId === cxCockpitCurrentId) || null;
    }
  }
  const otherCxCockpit = cxCockpitAccounts.filter((a) => a !== cxCurrentCockpit);
  const matchedCockpitCxIds = new Set(cxCurrentCockpit ? [cxCurrentCockpit.accountId] : []);

  const shouldIncludeCodexDefault =
    modelsPayload === null ||
    modelsPayload === undefined ||
    options.includeCodexDefault === true ||
    typeof options.codexDefaultLoggedIn === 'boolean' ||
    options.codexDefaultAuthFile !== undefined ||
    savedById.has('codex-default') ||
    Boolean(legacyCodexDefault) ||
    Boolean(cxCurrentCockpit);

  if (shouldIncludeCodexDefault) {
    seenIds.add('codex-default');
    const savedCxDefault = savedById.get('codex-default') || legacyCodexDefault;
    let customCodexList = null;
    if (typeof options.checkCodexModels === 'function') {
      const customRes = await options.checkCodexModels(null, { id: 'codex-default', authMode: 'codex-default' });
      if (Array.isArray(customRes) && customRes.length) customCodexList = customRes;
    }

    const cxPlanTier =
      (cxCurrentCockpit && cxCurrentCockpit.planTier) ||
      localCxMeta.planTier ||
      (cxDefaultLogged ? 'PLUS' : null);

    const shortPct = cxCurrentCockpit ? cxCurrentCockpit.shortPct : null;
    const weeklyPct = cxCurrentCockpit ? cxCurrentCockpit.weeklyPct : null;
    const shortResetAt = cxCurrentCockpit ? cxCurrentCockpit.shortResetAt : null;
    const weeklyResetAt = cxCurrentCockpit ? cxCurrentCockpit.weeklyResetAt : null;

    const cxDefaultModels = buildGptCodexModelsForPlan({
      planTier: cxPlanTier || 'PLUS',
      shortPct,
      shortResetAt,
      weeklyPct,
      weeklyResetAt,
      customModels: customCodexList,
    });

    const isCxQuotaExhausted = Boolean(
      (shortPct !== null && shortPct <= 0) ||
        (weeklyPct !== null && weeklyPct <= 0) ||
        (cxCurrentCockpit && cxCurrentCockpit.readyState === 'exhausted')
    );

    const cxAvail = cxDefaultLogged && !isCxQuotaExhausted ? filterNickAvailableModels(cxDefaultModels) : [];
    const cxReadyState = !cxDefaultLogged
      ? 'offline'
      : isCxQuotaExhausted || (cxDefaultModels.length > 0 && cxAvail.length === 0)
      ? 'exhausted'
      : 'ready';
    const cxCanPin = cxDefaultLogged && cxReadyState === 'ready';

    catalog.push({
      id: 'codex-default',
      label: (savedCxDefault && savedCxDefault.label) || 'GPT · Codex #1 (Chính)',
      provider: 'gpt',
      authMode: 'codex-default',
      builtIn: true,
      profileDir: null,
      gcpProject: null,
      email: (cxCurrentCockpit && cxCurrentCockpit.email) || localCxEmail || (savedCxDefault && savedCxDefault.email) || null,
      accountName: (cxCurrentCockpit && cxCurrentCockpit.name) || null,
      source: cxCurrentCockpit ? 'cockpit' : 'local',
      cockpitAccountId: (cxCurrentCockpit && cxCurrentCockpit.accountId) || null,
      planTier: cxPlanTier,
      isCurrent: Boolean(cxDefaultLogged),
      readyState: cxReadyState,
      cockpitReady: cxCurrentCockpit ? cxReadyState === 'ready' : false,
      quotaGrid: (cxCurrentCockpit && cxCurrentCockpit.quotaGrid) || null,
      lastSwitchedAt: (cxCurrentCockpit && cxCurrentCockpit.lastSwitchedAt) || null,
      lastRefreshedAt: (cxCurrentCockpit && cxCurrentCockpit.lastRefreshedAt) || capturedAt,
      loggedIn: cxDefaultLogged,
      canPin: cxCanPin,
      pinReason: !cxDefaultLogged
        ? 'Chưa đăng nhập GPT · Codex #1'
        : cxReadyState === 'exhausted'
        ? 'Tài khoản GPT · Codex đã hết hạn mức khả dụng'
        : 'Phiên GPT · Codex mặc định (~/.codex · Acc #1)',
      capturedAt,
      models: cxDefaultModels,
      availableModels: cxCanPin ? cxAvail : [],
    });
  }

  // 3. Saved custom multi-nick profiles
  const agyExe = options.agyExe !== undefined ? options.agyExe : 'agy';
  const remainingSaved = savedList.filter((n) => n && n.id && !seenIds.has(n.id));
  const nicksRoot = path.resolve(dataDir, 'nicks');

  const inspectNickProfileDir = (nick) => {
    let candidate;
    try {
      candidate = nick.profileDir && String(nick.profileDir).trim()
        ? String(nick.profileDir).trim()
        : defaultNickProfileDir(nick.id, dataDir);
    } catch (e) {
      return { ok: false, profileDir: null, realKey: null, reason: redactSecrets(e.message) };
    }
    try {
      const effectiveRealDir = verifySafeNickPath(nicksRoot, candidate);
      const realKey = process.platform === 'win32' ? effectiveRealDir.toLowerCase() : effectiveRealDir;
      return { ok: true, profileDir: candidate, realPath: effectiveRealDir, realKey, reason: null };
    } catch (e) {
      return {
        ok: false,
        profileDir: candidate,
        realKey: null,
        reason: redactSecrets(e.message),
      };
    }
  };

  const profileCheckById = new Map();
  const realProfileOwners = new Map();
  const adcGcpOwners = new Map();

  for (const nick of remainingSaved) {
    const mode = nick.authMode || 'codex-home';
    if (mode === 'codex-home' || mode === 'ag-adc' || mode === 'ag-profile') {
      const check = inspectNickProfileDir(nick);
      profileCheckById.set(nick.id, check);
      if (check.ok && check.realKey) {
        if (!realProfileOwners.has(check.realKey)) realProfileOwners.set(check.realKey, new Set());
        realProfileOwners.get(check.realKey).add(nick.id);
      }
    }
    if (mode === 'ag-adc' && nick.gcpProject && String(nick.gcpProject).trim()) {
      const gcpKey = String(nick.gcpProject).trim().toLowerCase();
      if (!adcGcpOwners.has(gcpKey)) adcGcpOwners.set(gcpKey, new Set());
      adcGcpOwners.get(gcpKey).add(nick.id);
    }
  }

  const resolvedCustom = await Promise.all(
    remainingSaved.map(async (nick) => {
      seenIds.add(nick.id);
      const authMode = nick.authMode || 'codex-home';

      if (authMode === 'codex-home') {
        const pCheck = profileCheckById.get(nick.id) || inspectNickProfileDir(nick);
        const dupProfile = Boolean(pCheck.ok && pCheck.realKey && (realProfileOwners.get(pCheck.realKey) || new Set()).size > 1);
        let loggedIn = false;
        let customCodexList = null;

        if (pCheck.ok) {
          if (typeof options.checkCodexLogin === 'function') {
            loggedIn = Boolean(await options.checkCodexLogin(pCheck.profileDir, nick));
          } else if (codexExe) {
            const r = await runFn(codexExe, ['login', 'status'], 10000, { CODEX_HOME: pCheck.profileDir });
            loggedIn = r.ok && isCodexLoginText(`${r.stdout}\n${r.stderr}`);
          } else {
            loggedIn = fs.existsSync(path.join(pCheck.profileDir, 'auth.json'));
          }

          if (typeof options.checkCodexModels === 'function') {
            const customRes = await options.checkCodexModels(pCheck.profileDir, nick);
            if (Array.isArray(customRes) && customRes.length) customCodexList = customRes;
          }
        }

        const localCxHomeMeta = pCheck.ok ? codexManager.readCodexAuthMeta(pCheck.profileDir) : { email: null, planTier: null };
        const localCxHomeEmail = localCxHomeMeta.email;
        const candidateEmail = String(nick.email || localCxHomeEmail || '').trim().toLowerCase();
        const ckCxMatch = candidateEmail
          ? otherCxCockpit.find((a) => !matchedCockpitCxIds.has(a.accountId) && String(a.email || '').trim().toLowerCase() === candidateEmail)
          : null;
        if (ckCxMatch) {
          matchedCockpitCxIds.add(ckCxMatch.accountId);
          if (demoProfileSignedIn && typeof options.checkCodexLogin !== 'function') {
            loggedIn = ckCxMatch.readyState !== 'needs_verification';
          }
        }

        const resolvedPlan =
          (ckCxMatch && ckCxMatch.planTier) ||
          localCxHomeMeta.planTier ||
          (loggedIn ? 'PLUS' : null);
        const shortPct = ckCxMatch ? ckCxMatch.shortPct : null;
        const weeklyPct = ckCxMatch ? ckCxMatch.weeklyPct : null;

        const codexModels = buildGptCodexModelsForPlan({
          planTier: resolvedPlan || 'PLUS',
          shortPct,
          shortResetAt: ckCxMatch ? ckCxMatch.shortResetAt : null,
          weeklyPct,
          weeklyResetAt: ckCxMatch ? ckCxMatch.weeklyResetAt : null,
          customModels: customCodexList,
        });

        const expectedEmail = (ckCxMatch && ckCxMatch.email) || nick.email || null;
        const cxEmailMismatch = Boolean(
          localCxHomeEmail && expectedEmail && localCxHomeEmail.trim().toLowerCase() !== expectedEmail.trim().toLowerCase()
        );
        const isQuotaExhausted = Boolean(
          (shortPct !== null && shortPct <= 0) ||
            (weeklyPct !== null && weeklyPct <= 0) ||
            (ckCxMatch && ckCxMatch.readyState === 'exhausted')
        );
        const avail = isQuotaExhausted ? [] : filterNickAvailableModels(codexModels);
        const cockpitQuotaState = isQuotaExhausted || (codexModels.length > 0 && avail.length === 0) ? 'exhausted' : 'ready';
        const cockpitReady = Boolean(ckCxMatch && cockpitQuotaState === 'ready');
        const readyState = !pCheck.ok || dupProfile
          ? 'offline'
          : ckCxMatch
          ? cockpitQuotaState
          : !loggedIn
          ? 'offline'
          : codexModels.length > 0 && avail.length === 0
          ? 'exhausted'
          : 'ready';
        const effectiveLogged = Boolean(pCheck.ok && loggedIn);
        const canPin = Boolean(pCheck.ok && !dupProfile && effectiveLogged && !cxEmailMismatch && readyState === 'ready');
        const pinReason = !pCheck.ok
          ? pCheck.reason
          : dupProfile
          ? 'Trùng thư mục profileDir thực tế với một nick khác; không thể cô lập CODEX_HOME'
          : cxEmailMismatch
          ? `CODEX_HOME riêng đang đăng nhập email khác (${localCxHomeEmail})`
          : !effectiveLogged
          ? cockpitReady
            ? 'Sẵn sàng trong Cockpit — mở cửa sổ đăng nhập CODEX_HOME riêng 1 lần để ghim song song'
            : 'Chưa đăng nhập CODEX_HOME này'
          : readyState === 'exhausted'
          ? 'Tài khoản GPT · Codex đã hết hạn mức khả dụng'
          : 'Cô lập qua CODEX_HOME riêng';

        return {
          id: nick.id,
          label: nick.label || nick.id,
          provider: 'gpt',
          authMode: 'codex-home',
          builtIn: false,
          profileDir: pCheck.profileDir,
          gcpProject: null,
          email: expectedEmail || localCxHomeEmail || null,
          accountName: (ckCxMatch && ckCxMatch.name) || null,
          source: ckCxMatch ? 'cockpit' : 'saved',
          cockpitAccountId: (ckCxMatch && ckCxMatch.accountId) || null,
          planTier: resolvedPlan,
          isCurrent: false,
          readyState,
          cockpitReady,
          dupProfile,
          emailMismatch: cxEmailMismatch,
          quotaGrid: (ckCxMatch && ckCxMatch.quotaGrid) || null,
          lastSwitchedAt: (ckCxMatch && ckCxMatch.lastSwitchedAt) || null,
          lastRefreshedAt: (ckCxMatch && ckCxMatch.lastRefreshedAt) || capturedAt,
          loggedIn: effectiveLogged,
          canPin,
          pinReason,
          capturedAt,
          models: codexModels,
          availableModels: canPin ? avail : [],
        };
      }

      if (authMode === 'ag-adc') {
        const pCheck = profileCheckById.get(nick.id) || inspectNickProfileDir(nick);
        const dupProfile = Boolean(pCheck.ok && pCheck.realKey && (realProfileOwners.get(pCheck.realKey) || new Set()).size > 1);
        const gcpProject = nick.gcpProject ? String(nick.gcpProject).trim() : null;
        const sharedGcp = Boolean(gcpProject && (adcGcpOwners.get(gcpProject.toLowerCase()) || new Set()).size > 1);
        const adcFile = pCheck.ok ? path.join(pCheck.profileDir, 'application_default_credentials.json') : null;
        const loggedIn = Boolean(pCheck.ok && adcFile && fs.existsSync(adcFile));
        const canPin = Boolean(pCheck.ok && !dupProfile && loggedIn && gcpProject);

        let adcModels = nativeAgModels.length ? nativeAgModels : DEFAULT_AG_MODELS.map((m) => makeNullQuotaModel(m.id, m.displayName, m.provider));
        if (canPin) {
          let adcQuota = null;
          if (typeof options.checkAdcQuota === 'function') {
            adcQuota = await options.checkAdcQuota(pCheck.profileDir, gcpProject, nick);
          } else {
            const r = await runFn(agyExe, ['-p', '/usage', '--output-format', 'json'], 15000, {
              CLOUDSDK_CONFIG: pCheck.profileDir,
              AGY_ADC_AUTH: 'true',
              GOOGLE_CLOUD_QUOTA_PROJECT: gcpProject,
            });
            try {
              const json = JSON.parse(r.stdout);
              if (json && json.command && json.command.data && Array.isArray(json.command.data.groups)) {
                adcQuota = {
                  ok: true,
                  groups: json.command.data.groups.map((g) => ({
                    name: g.name || '',
                    buckets: (Array.isArray(g.buckets) ? g.buckets : []).map((b) => ({
                      id: b.id || '',
                      window: b.window || '',
                      name: b.name || '',
                      pct: typeof b.remaining_fraction === 'number' ? `${Math.round(b.remaining_fraction * 100)}%` : null,
                      resetTime: b.reset_time || null,
                    })),
                  })),
                };
              }
            } catch {
              adcQuota = null;
            }
          }
          adcModels = applyQuotaToNativeModels(adcModels, adcQuota, modelsPayload === null);
        }

        const pinReason = !pCheck.ok
          ? pCheck.reason
          : dupProfile
          ? 'Trùng thư mục profileDir thực tế với một nick khác; không thể cô lập CLOUDSDK_CONFIG'
          : !loggedIn
          ? 'Chưa đăng nhập ADC (thiếu application_default_credentials.json)'
          : !gcpProject
          ? 'Thiếu GCP Project ID để cô lập quota ADC'
          : sharedGcp
          ? `Cô lập CLOUDSDK_CONFIG riêng nhưng đang dùng chung hạn mức GCP project (${gcpProject}) với nick khác`
          : 'Cô lập qua CLOUDSDK_CONFIG + GOOGLE_CLOUD_QUOTA_PROJECT';

        return {
          id: nick.id,
          label: nick.label || nick.id,
          provider: 'antigravity',
          authMode: 'ag-adc',
          builtIn: false,
          profileDir: pCheck.profileDir,
          gcpProject,
          email: nick.email || null,
          planTier: 'PRO',
          dupProfile,
          loggedIn,
          canPin,
          pinReason,
          capturedAt,
          models: adcModels,
          availableModels: canPin ? filterNickAvailableModels(adcModels) : [],
        };
      }

      if (authMode === 'ag-profile') {
        const pCheck = profileCheckById.get(nick.id) || inspectNickProfileDir(nick);
        const dupProfile = Boolean(pCheck.ok && pCheck.realKey && (realProfileOwners.get(pCheck.realKey) || new Set()).size > 1);
        const vscdb = pCheck.ok ? path.join(pCheck.profileDir, 'User', 'globalStorage', 'state.vscdb') : null;
        const vscdbMeta = vscdb ? readVscdbMetaFn(vscdb) : null;

        let loggedIn = false;
        if (pCheck.ok) {
          if (typeof options.checkAgProfileLogin === 'function') {
            loggedIn = Boolean(await options.checkAgProfileLogin(pCheck.profileDir, nick));
          } else if (vscdb) {
            loggedIn = await appSignedInFn(vscdb);
          }
        }

        const candidateEmail = String(nick.email || (vscdbMeta && vscdbMeta.email) || '').trim().toLowerCase();
        const ckMatch = candidateEmail
          ? otherAgCockpit.find((a) => !matchedCockpitAgIds.has(a.accountId) && String(a.email || '').trim().toLowerCase() === candidateEmail)
          : null;

        if (ckMatch) {
          matchedCockpitAgIds.add(ckMatch.accountId);
          const isNeedsVerify = ckMatch.readyState === 'needs_verification';
          const isDisabled = Boolean(ckMatch.disabled);
          const resolvedPlan = ckMatch.planTier || (vscdbMeta && vscdbMeta.planTier) || null;
          const ckModels =
            isNeedsVerify || isDisabled
              ? []
              : buildCockpitAccountModels({ ...ckMatch, planTier: resolvedPlan }, nativeAgModels);
          const ckAvail = isNeedsVerify || isDisabled ? [] : filterNickAvailableModels(ckModels);
          const profileSignedIn =
            typeof options.checkAgProfileLogin === 'function'
              ? loggedIn
              : demoProfileSignedIn
              ? !isNeedsVerify && !isDisabled
              : loggedIn;
          const emailMismatch = Boolean(
            vscdbMeta &&
              vscdbMeta.email &&
              ckMatch.email &&
              vscdbMeta.email.trim().toLowerCase() !== ckMatch.email.trim().toLowerCase()
          );
          const cockpitQuotaState = isDisabled
            ? 'offline'
            : isNeedsVerify
            ? 'needs_verification'
            : ckMatch.readyState === 'exhausted' || (ckModels.length > 0 && ckAvail.length === 0)
            ? 'exhausted'
            : 'ready';
          const readyState = !pCheck.ok || dupProfile ? 'offline' : cockpitQuotaState;
          const cockpitReady = Boolean(readyState === 'ready');
          const ckLoggedIn = isNeedsVerify || isDisabled ? false : Boolean(pCheck.ok && profileSignedIn);
          const canPin = Boolean(pCheck.ok && !dupProfile && !isNeedsVerify && !isDisabled && ckLoggedIn && !emailMismatch && readyState === 'ready');
          const canSwitchAndPin = Boolean(pCheck.ok && !dupProfile && cockpitReady && !emailMismatch);
          const pinReason = !pCheck.ok
            ? pCheck.reason
            : dupProfile
            ? 'Trùng thư mục profileDir thực tế với một nick khác'
            : isDisabled
            ? 'Tài khoản đang bị vô hiệu hoá trong Cockpit Tools'
            : isNeedsVerify
            ? 'Cần xác minh web trước khi dùng'
            : emailMismatch
            ? `Cửa sổ riêng đang đăng nhập email khác (${vscdbMeta.email})`
            : !ckLoggedIn
            ? 'Sẵn sàng trong Cockpit — có thể kích hoạt trực tiếp hoặc tự động nạp vào cửa sổ riêng song song'
            : readyState === 'exhausted'
            ? 'Tài khoản đã hết hạn mức khả dụng'
            : 'Cửa sổ Antigravity độc lập (--user-data-dir riêng · gộp hạn mức từ Cockpit Tools)';

          return {
            id: nick.id,
            label: nick.label || ckMatch.email || nick.id,
            provider: 'antigravity',
            authMode: 'ag-profile',
            builtIn: false,
            profileDir: pCheck.profileDir,
            gcpProject: null,
            email: ckMatch.email || nick.email || (vscdbMeta && vscdbMeta.email) || null,
            accountName: ckMatch.name || (vscdbMeta && vscdbMeta.name) || null,
            source: 'cockpit',
            cockpitAccountId: ckMatch.accountId,
            planTier: resolvedPlan,
            isCurrent: false,
            disabled: isDisabled,
            readyState,
            cockpitReady,
            canSwitchAndPin,
            dupProfile,
            emailMismatch,
            quotaGrid: ckMatch.quotaGrid,
            lastSwitchedAt: ckMatch.lastSwitchedAt,
            lastRefreshedAt: ckMatch.lastRefreshedAt || capturedAt,
            loggedIn: ckLoggedIn,
            canPin,
            pinReason,
            capturedAt,
            models: ckModels,
            availableModels: canPin || canSwitchAndPin ? ckAvail : [],
          };
        }

        const savedEmailMismatch = Boolean(
          vscdbMeta &&
            vscdbMeta.email &&
            nick.email &&
            vscdbMeta.email.trim().toLowerCase() !== nick.email.trim().toLowerCase()
        );
        const canPin = Boolean(pCheck.ok && !dupProfile && loggedIn && !savedEmailMismatch);
        const localPlan = (vscdbMeta && vscdbMeta.planTier) || null;
        const basePool = buildLocalAgModelsForPlan(nativeAgModels, localPlan);
        const profileModels = basePool.map((m) => makeNullQuotaModel(m.id, m.displayName, m.provider));
        const pinReason = !pCheck.ok
          ? pCheck.reason
          : dupProfile
          ? 'Trùng thư mục profileDir thực tế với một nick khác'
          : savedEmailMismatch
          ? `Cửa sổ riêng đang đăng nhập email khác (${vscdbMeta.email})`
          : loggedIn
          ? 'Cửa sổ Antigravity độc lập (--user-data-dir riêng · chạy song song Acc #2)'
          : 'Chưa login Google trong cửa sổ Antigravity #2 (bấm Mở cửa sổ để đăng nhập)';

        return {
          id: nick.id,
          label: nick.label || nick.id,
          provider: 'antigravity',
          authMode: 'ag-profile',
          builtIn: false,
          profileDir: pCheck.profileDir,
          gcpProject: null,
          email: nick.email || (vscdbMeta && vscdbMeta.email) || null,
          accountName: (vscdbMeta && vscdbMeta.name) || null,
          planTier: localPlan,
          dupProfile,
          emailMismatch: savedEmailMismatch,
          loggedIn,
          canPin,
          pinReason,
          capturedAt,
          models: profileModels,
          availableModels: canPin ? filterNickAvailableModels(profileModels) : [],
        };
      }

      const winRoot = nick.profileDir || nick2Root || '';
      const loggedIn = Boolean(winRoot && fs.existsSync(path.join(winRoot, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')));
      return {
        id: nick.id,
        label: nick.label || nick.id,
        provider: 'antigravity',
        authMode: authMode === 'ag-windows-user' ? 'ag-windows-user' : authMode,
        builtIn: false,
        profileDir: nick.profileDir || null,
        gcpProject: null,
        email: nick.email || null,
        loggedIn,
        canPin: false,
        pinReason: 'Windows dùng chung keyring gemini:antigravity cho cùng OS user; cần dùng cửa sổ riêng hoặc ADC để cô lập',
        capturedAt,
        models: nativeAgModels,
        availableModels: [],
      };
    })
  );

  // 3b. Auto-discover remaining Cockpit Antigravity accounts as `ag-ck-*` nicks
  const unclaimedAgCockpit = otherAgCockpit.filter((acc) => Boolean(acc && !matchedCockpitAgIds.has(acc.accountId)));
  const autoCkAgNicks = (
    await Promise.all(
      unclaimedAgCockpit.map(async (acc) => {
        const ckId = cockpitNickId('ag-ck', acc.accountId);
        if (seenIds.has(ckId)) return null;
        seenIds.add(ckId);

        const pCheck = inspectNickProfileDir({ id: ckId, authMode: 'ag-profile' });
        const ckProfileDir = pCheck.profileDir || path.join(dataDir, 'nicks', ckId);
        const dupProfile = Boolean(pCheck.ok && pCheck.realKey && (realProfileOwners.get(pCheck.realKey) || new Set()).size > 0);
        const vscdb = pCheck.ok ? path.join(ckProfileDir, 'User', 'globalStorage', 'state.vscdb') : null;
        const vscdbMeta = vscdb ? readVscdbMetaFn(vscdb) : null;

        const isNeedsVerify = acc.readyState === 'needs_verification';
        const isDisabled = Boolean(acc.disabled);
        let profileSignedIn = false;
        if (pCheck.ok && !isNeedsVerify && !isDisabled) {
          if (typeof options.checkAgProfileLogin === 'function') {
            profileSignedIn = Boolean(await options.checkAgProfileLogin(ckProfileDir, { id: ckId, email: acc.email, authMode: 'ag-profile' }));
          } else if (demoProfileSignedIn) {
            profileSignedIn = true;
          } else if (vscdb) {
            profileSignedIn = await appSignedInFn(vscdb);
          }
        }

        const emailMismatch = Boolean(
          vscdbMeta &&
            vscdbMeta.email &&
            acc.email &&
            vscdbMeta.email.trim().toLowerCase() !== acc.email.trim().toLowerCase()
        );
        const resolvedPlan = acc.planTier || (vscdbMeta && vscdbMeta.planTier) || null;
        const accModels =
          isNeedsVerify || isDisabled
            ? []
            : buildCockpitAccountModels({ ...acc, planTier: resolvedPlan }, nativeAgModels);
        const avail = isNeedsVerify || isDisabled ? [] : filterNickAvailableModels(accModels);
        const readyState = isDisabled
          ? 'offline'
          : isNeedsVerify
          ? 'needs_verification'
          : !pCheck.ok || dupProfile
          ? 'offline'
          : acc.readyState === 'exhausted' || (accModels.length > 0 && avail.length === 0)
          ? 'exhausted'
          : 'ready';
        const cockpitReady = Boolean(readyState === 'ready');
        const loggedIn = isNeedsVerify || isDisabled ? false : Boolean(pCheck.ok && profileSignedIn);
        const canPin = Boolean(pCheck.ok && !dupProfile && !isNeedsVerify && !isDisabled && loggedIn && !emailMismatch && readyState === 'ready');
        const canSwitchAndPin = Boolean(pCheck.ok && !dupProfile && cockpitReady && !emailMismatch);
        const pinReason = !pCheck.ok
          ? pCheck.reason
          : dupProfile
          ? 'Trùng thư mục profileDir thực tế với một nick khác'
          : isDisabled
          ? 'Tài khoản đang bị vô hiệu hoá trong Cockpit Tools'
          : isNeedsVerify
          ? 'Cần xác minh web trước khi dùng'
          : emailMismatch
          ? `Cửa sổ riêng đang đăng nhập email khác (${vscdbMeta.email})`
          : !loggedIn
          ? 'Sẵn sàng trong Cockpit — có thể kích hoạt trực tiếp hoặc tự động nạp vào cửa sổ riêng song song'
          : readyState === 'exhausted'
          ? 'Tài khoản đã hết hạn mức khả dụng'
          : 'Cửa sổ Antigravity độc lập (--user-data-dir riêng · chạy song song)';

        return {
          id: ckId,
          label: acc.email || ckId,
          provider: 'antigravity',
          authMode: 'ag-profile',
          builtIn: true,
          profileDir: ckProfileDir,
          gcpProject: null,
          email: acc.email || null,
          accountName: acc.name || (vscdbMeta && vscdbMeta.name) || null,
          source: 'cockpit',
          cockpitAccountId: acc.accountId,
          planTier: resolvedPlan,
          isCurrent: false,
          disabled: isDisabled,
          readyState,
          cockpitReady,
          canSwitchAndPin,
          dupProfile,
          emailMismatch,
          quotaGrid: acc.quotaGrid,
          lastSwitchedAt: acc.lastSwitchedAt,
          lastRefreshedAt: acc.lastRefreshedAt || capturedAt,
          loggedIn,
          canPin,
          pinReason,
          capturedAt,
          models: accModels,
          availableModels: canPin || canSwitchAndPin ? avail : [],
        };
      })
    )
  ).filter(Boolean);
  if (autoCkAgNicks.length > 0) {
    catalog.splice(1, 0, ...autoCkAgNicks);
  }

  // 3c. Auto-discover remaining Cockpit GPT · Codex accounts as `cx-ck-*` nicks
  const unclaimedCxCockpit = otherCxCockpit.filter((acc) => Boolean(acc && !matchedCockpitCxIds.has(acc.accountId)));
  const autoCkCxNicks = (
    await Promise.all(
      unclaimedCxCockpit.map(async (acc) => {
        const cxId = cockpitNickId('cx-ck', acc.accountId);
        if (seenIds.has(cxId)) return null;
        seenIds.add(cxId);

        const pCheck = inspectNickProfileDir({ id: cxId, authMode: 'codex-home' });
        const cxProfileDir = pCheck.profileDir || path.join(dataDir, 'nicks', cxId);
        const dupProfile = Boolean(pCheck.ok && pCheck.realKey && (realProfileOwners.get(pCheck.realKey) || new Set()).size > 0);
        const localCxHomeMeta = pCheck.ok ? codexManager.readCodexAuthMeta(cxProfileDir) : { email: null, planTier: null };
        const localCxHomeEmail = localCxHomeMeta.email;

        let profileSignedIn = false;
        if (pCheck.ok) {
          if (typeof options.checkCodexLogin === 'function') {
            profileSignedIn = Boolean(await options.checkCodexLogin(cxProfileDir, { id: cxId, email: acc.email, authMode: 'codex-home' }));
          } else if (demoProfileSignedIn) {
            profileSignedIn = acc.readyState !== 'needs_verification';
          } else if (codexExe && (options.codexExe !== undefined || fs.existsSync(cxProfileDir))) {
            const r = await runFn(codexExe, ['login', 'status'], 10000, { CODEX_HOME: cxProfileDir });
            profileSignedIn = r.ok && isCodexLoginText(`${r.stdout}\n${r.stderr}`);
          } else {
            profileSignedIn = fs.existsSync(path.join(cxProfileDir, 'auth.json'));
          }
        }

        const emailMismatch = Boolean(
          localCxHomeEmail &&
            acc.email &&
            localCxHomeEmail.trim().toLowerCase() !== acc.email.trim().toLowerCase()
        );
        const resolvedPlan = acc.planTier || localCxHomeMeta.planTier || 'PLUS';
        const cxModels = buildGptCodexModelsForPlan({
          planTier: resolvedPlan,
          shortPct: acc.shortPct,
          shortResetAt: acc.shortResetAt,
          weeklyPct: acc.weeklyPct,
          weeklyResetAt: acc.weeklyResetAt,
        });
        const isExhausted = Boolean(
          acc.readyState === 'exhausted' ||
            (acc.shortPct !== null && acc.shortPct <= 0) ||
            (acc.weeklyPct !== null && acc.weeklyPct <= 0)
        );
        const avail = isExhausted ? [] : filterNickAvailableModels(cxModels);
        const readyState = !pCheck.ok || dupProfile
          ? 'offline'
          : isExhausted || (cxModels.length > 0 && avail.length === 0)
          ? 'exhausted'
          : 'ready';
        const cockpitReady = Boolean(readyState === 'ready');
        const loggedIn = Boolean(pCheck.ok && profileSignedIn);
        const canPin = Boolean(pCheck.ok && !dupProfile && loggedIn && !emailMismatch && readyState === 'ready');
        const pinReason = !pCheck.ok
          ? pCheck.reason
          : dupProfile
          ? 'Trùng thư mục profileDir thực tế với một nick khác; không thể cô lập CODEX_HOME'
          : emailMismatch
          ? `CODEX_HOME riêng đang đăng nhập email khác (${localCxHomeEmail})`
          : !loggedIn
          ? 'Sẵn sàng trong Cockpit — mở cửa sổ đăng nhập CODEX_HOME riêng 1 lần để ghim song song'
          : readyState === 'exhausted'
          ? 'Tài khoản GPT · Codex đã hết hạn mức khả dụng'
          : 'Cô lập qua CODEX_HOME riêng';

        return {
          id: cxId,
          label: acc.email || cxId,
          provider: 'gpt',
          authMode: 'codex-home',
          builtIn: true,
          profileDir: cxProfileDir,
          gcpProject: null,
          email: acc.email || null,
          accountName: acc.name || null,
          source: 'cockpit',
          cockpitAccountId: acc.accountId,
          planTier: resolvedPlan,
          isCurrent: false,
          readyState,
          cockpitReady,
          dupProfile,
          emailMismatch,
          quotaGrid: acc.quotaGrid,
          lastSwitchedAt: acc.lastSwitchedAt,
          lastRefreshedAt: acc.lastRefreshedAt || capturedAt,
          loggedIn,
          canPin,
          pinReason,
          capturedAt,
          models: cxModels,
          availableModels: canPin ? avail : [],
        };
      })
    )
  ).filter(Boolean);
  catalog.push(...autoCkCxNicks);
  catalog.push(...resolvedCustom);

  let finalCatalog = catalog.map((n) => finalizeCatalogNick(n));
  if (options && options.liveLsSnapshots) {
    finalCatalog = mergeLiveLsQuotas(finalCatalog, options.liveLsSnapshots);
  }
  return finalCatalog;
}

module.exports = {
  GPT_CODEX_MODELS_BY_TIER,
  AG_ULTRA_MODELS,
  AG_PRO_MODELS,
  AG_FREE_MODELS,
  DEFAULT_AG_MODELS,
  VERIFY_GOOGLE_URL,
  cockpitNickId,
  toIsoTimestamp,
  parsePctValue,
  normalizePlanTier,
  canonicalizeCockpitModelMetric,
  normalizeCatalogModel,
  makeNullQuotaModel,
  filterNickAvailableModels,
  buildAgQuotaGridCells,
  buildGptQuotaGridCells,
  buildAgQuotaGridFromModels,
  computeReadyQuotaPct,
  buildDemoCockpitOverview,
  readCockpitOverview,
  buildCockpitAccountModels,
  buildLocalAgModelsForPlan,
  buildGptCodexModelsForPlan,
  finalizeCatalogNick,
  collapseLocalQuotaVariants,
  mergeLiveLsQuotas,
  applyQuotaToNativeModels,
  resolveNickCatalog,
};
