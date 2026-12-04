'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const store = require('./store');

const HOME = os.homedir();
const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');

function findSecondaryUserRoot() {
  if (process.env.AGY_NICK2_ROOT) return process.env.AGY_NICK2_ROOT;
  const usersDir = path.dirname(HOME);
  const skip = new Set([path.basename(HOME).toLowerCase(), 'public', 'default', 'default user', 'all users']);
  try {
    for (const d of fs.readdirSync(usersDir, { withFileTypes: true })) {
      if (!d.isDirectory() || skip.has(d.name.toLowerCase())) continue;
      const candidate = path.join(usersDir, d.name);
      if (fs.existsSync(path.join(candidate, '.gemini'))) return candidate;
    }
  } catch {
    // ignore
  }
  return '';
}

const PATHS = {
  agy: path.join(LOCALAPPDATA, 'agy', 'bin', 'agy.exe'),
  agyCliSettings: path.join(HOME, '.gemini', 'antigravity-cli', 'settings.json'),
  agyOauthToken: path.join(HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
  nick2Root: findSecondaryUserRoot(),
  agyByom: path.join(LOCALAPPDATA, 'agy-byom', 'bin', 'agy-byom.exe'),
  mcpConfig: path.join(HOME, '.gemini', 'config', 'mcp_config.json'),
  mcpSchemaDir: path.join(HOME, '.gemini', 'antigravity', 'mcp', 'codex'),
  codexBinRoot: path.join(LOCALAPPDATA, 'OpenAI', 'Codex', 'bin'),
};

function redactSecrets(text) {
  if (text == null) return '';
  let out = String(text);
  out = out.replace(/github_pat_[A-Za-z0-9_]{12,}/g, '••••');
  out = out.replace(/gh[pousr]_[A-Za-z0-9_]{12,}/g, '••••');
  out = out.replace(/sk-(?:proj-)?[A-Za-z0-9_-]{12,}/g, '••••');
  out = out.replace(/AIza[0-9A-Za-z_-]{16,}/g, '••••');
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1••••');
  out = out.replace(/(GH_TOKEN=)\S+/g, '$1••••');
  out = out.replace(/(password\s*[:=]\s*)\S+/gi, '$1••••');
  out = out.replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|oauth[_-]?token|client[_-]?secret)\s*[:=]\s*)\S+/gi, '$1••••');
  out = out.replace(/(key=)[^\s&#"']+/gi, '$1••••');
  return out;
}

function run(file, args, timeoutMs = 15000, extraEnv = null) {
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

function resolveExe(preferred, fallbackName) {
  if (preferred && fs.existsSync(preferred)) return preferred;
  return fallbackName;
}

function tryParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function getAgyVersion() {
  const exe = resolveExe(PATHS.agy, 'agy');
  const r = await run(exe, ['--version']);
  const nick1Logged = fs.existsSync(PATHS.agyOauthToken);
  const nick2UserExists = Boolean(PATHS.nick2Root && fs.existsSync(PATHS.nick2Root));
  const nick2Logged = Boolean(nick2UserExists && fs.existsSync(path.join(PATHS.nick2Root, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')));
  if (!r.ok) return { ok: false, error: redactSecrets(r.error || r.stderr.trim()), nick1Logged, nick2UserExists, nick2Logged };
  return {
    ok: true,
    path: exe,
    version: redactSecrets((r.stdout || r.stderr).trim().split(/\r?\n/)[0]),
    nick1Logged,
    nick2UserExists,
    nick2Logged,
  };
}

function parseAgyUsage(json) {
  const groups = json && json.command && json.command.data && Array.isArray(json.command.data.groups) ? json.command.data.groups : null;
  if (!groups) return { ok: false, error: 'Không đọc được dữ liệu /usage' };
  return {
    ok: true,
    groups: groups.map((g) => ({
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

async function getAgyQuota(extraEnv = null, timeoutMs = 20000) {
  const exe = resolveExe(PATHS.agy, 'agy');
  const r = await run(exe, ['-p', '/usage', '--output-format', 'json'], timeoutMs, extraEnv);
  const json = tryParseJson(r.stdout);
  if (!json) return { ok: false, error: redactSecrets(r.error || r.stderr.trim() || 'Không lấy được quota') };
  return parseAgyUsage(json);
}

function byomFallback(modelsFilePath) {
  const byId = new Map();
  if (modelsFilePath && fs.existsSync(modelsFilePath)) {
    try {
      for (const m of JSON.parse(fs.readFileSync(modelsFilePath, 'utf8')).models || []) {
        if (m && String(m.id).startsWith('byom/')) byId.set(m.id, { ...m, quotaRemaining: null, quotaResets: null, weeklyRemaining: null, weeklyResets: null });
      }
    } catch {
      // ignore
    }
  }
  if (fs.existsSync(PATHS.agyCliSettings)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(PATHS.agyCliSettings, 'utf8'));
      const custom = (cfg.customModelsConfig && cfg.customModelsConfig.customModels) || [];
      for (const cm of custom) {
        const slug = String(cm.modelName || '').split('/').pop();
        if (!slug) continue;
        for (const [eff, label] of [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra']]) {
          const id = `byom/${slug}-${eff}`;
          if (!byId.has(id)) {
            byId.set(id, { id, displayName: `${cm.label || slug} (${label})`, quotaRemaining: null, quotaResets: null, weeklyRemaining: null, weeklyResets: null });
          }
        }
      }
    } catch {
      // ignore
    }
  }
  return [...byId.values()];
}

function pickQuotaBuckets(quota, re) {
  const g = quota && quota.ok && Array.isArray(quota.groups) ? quota.groups.find((x) => re.test(x.name)) : null;
  if (!g) return null;
  const b5 = g.buckets.find((b) => b.window === '5h') || null;
  const bw = g.buckets.find((b) => b.window === 'weekly') || null;
  return { b5, bw };
}

/**
 * Live snapshot without asking an agent: `agy models` (ids) + `agy -p /usage` (local slash command, 0 tokens)
 * for Antigravity quota, keeping the 5h and weekly buckets. byom/* models route through agy-byom
 * (ChatGPT pool / API keys), which /usage does not cover, so their quota stays unknown (null).
 */
async function refreshModelsLive(modelsFilePath) {
  const exe = resolveExe(PATHS.agy, 'agy');
  const [gw, quota] = await Promise.all([getByomGateway(), getAgyQuota()]);
  const endpoint = process.env.CLOUD_CODE_URL || (gw && gw.ok && gw.endpointBase ? gw.endpointBase : 'http://127.0.0.1:24180');
  let modelsRes = await run(exe, ['models'], 20000, endpoint ? { CLOUD_CODE_URL: endpoint, GOOGLE_GEMINI_BASE_URL: endpoint } : null);
  if (!modelsRes.ok && !process.env.CLOUD_CODE_URL) modelsRes = await run(exe, ['models'], 20000);
  if (!modelsRes.ok) throw new Error(redactSecrets(modelsRes.error || modelsRes.stderr.trim() || 'agy models thất bại'));
  const gem = pickQuotaBuckets(quota, /gemini/i);
  const third = pickQuotaBuckets(quota, /claude|gpt/i);
  const models = [];
  for (const line of modelsRes.stdout.split(/\r?\n/)) {
    const parts = line.split('\t');
    if (parts.length < 2) continue;
    const id = parts[0].trim();
    if (!id || id.startsWith('Fetching')) continue;
    const q = id.startsWith('byom/') ? null : /claude|opus|sonnet/i.test(id) ? third : /gemini/i.test(id) ? gem : null;
    models.push({
      id,
      displayName: parts[1].trim(),
      quotaRemaining: q && q.b5 ? q.b5.pct : null,
      quotaResets: q && q.b5 ? q.b5.resetTime : null,
      weeklyRemaining: q && q.bw ? q.bw.pct : null,
      weeklyResets: q && q.bw ? q.bw.resetTime : null,
    });
  }
  const payload = { capturedAt: new Date().toISOString(), source: 'agy models + agy -p /usage', models, quota };
  // `agy models` sometimes returns no byom/* entries (gateway restarting, e.g. right after a ChatGPT login).
  // Never let that wipe the GPT list: fall back to the previous snapshot, then to the CLI's custom models.
  if (!models.some((m) => m.id.startsWith('byom/'))) {
    const fallback = byomFallback(modelsFilePath);
    models.push(...fallback);
    if (fallback.length) payload.source += ' (+byom fallback)';
  }
  if (modelsFilePath) {
    store.writeJson(modelsFilePath, payload);
  }
  return payload;
}

function parseByomAccounts(json) {
  if (!json || typeof json !== 'object') return { ok: false, error: 'Không đọc được JSON từ agy-byom' };
  const accounts = Array.isArray(json.accounts) ? json.accounts : [];
  return {
    ok: true,
    accounts: accounts.map((a) => ({
      id: a.id || '',
      email: a.email || '',
      name: a.name || '',
      authMode: a.authMode || '',
      planType: a.planType || '',
      status: a.status || '',
      active: Boolean(a.active),
      priority: a.priority ?? null,
      expiresAt: typeof a.expiresAt === 'number' ? new Date(a.expiresAt).toISOString() : a.expiresAt || null,
      updatedAt: a.updatedAt || null,
    })),
    pool: json.pool || null,
  };
}

async function getByomAccounts() {
  const exe = resolveExe(PATHS.agyByom, 'agy-byom');
  const r = await run(exe, ['chatgpt', 'status', '--json']);
  const json = tryParseJson(r.stdout);
  if (!json) return { ok: false, error: redactSecrets(r.error || r.stderr.trim() || 'agy-byom không trả JSON') };
  return parseByomAccounts(json);
}

async function getByomGateway() {
  const exe = resolveExe(PATHS.agyByom, 'agy-byom');
  const r = await run(exe, ['status']);
  const json = tryParseJson(r.stdout);
  if (!json) {
    return {
      ok: false,
      error: redactSecrets(r.error || 'agy-byom status không trả JSON'),
      raw: redactSecrets((r.stdout || r.stderr).slice(0, 800)),
    };
  }
  const ag = json.antigravity || {};
  return {
    ok: true,
    inSync: ag.inSync ?? null,
    endpointBase: ag.endpointBase || null,
    gateway: json.gateway || json.server || null,
    ideInSync: ag.ide ? Boolean(ag.ide.installed && ag.ide.inSync) : false,
    agentHook: ag.desktopHook ? Boolean(ag.desktopHook.installed) : false,
    cliInSync: Boolean(ag.settingsExists && ag.inSync),
    syncedCount: Array.isArray(ag.syncedKeys) ? ag.syncedKeys.length : 0,
  };
}

function resolveCodexBin() {
  if (process.env.CODEX_BIN && fs.existsSync(process.env.CODEX_BIN)) return process.env.CODEX_BIN;
  if (!fs.existsSync(PATHS.codexBinRoot)) return null;
  const candidates = [];
  for (const entry of fs.readdirSync(PATHS.codexBinRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const exe = path.join(PATHS.codexBinRoot, entry.name, 'codex.exe');
    if (fs.existsSync(exe)) candidates.push({ exe, mtime: fs.statSync(exe).mtimeMs });
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  return candidates.length ? candidates[0].exe : null;
}

function isCodexLoginText(text) {
  return /logged in/i.test(text) && !/not logged in/i.test(text);
}

async function getCodexStatus() {
  const exe = resolveCodexBin();
  if (!exe) return { ok: false, error: 'Không tìm thấy codex.exe' };
  const v = await run(exe, ['--version']);
  const l = await run(exe, ['login', 'status']);
  const rawLogin = [l.stdout, l.stderr].map((s) => s.trim()).filter(Boolean).join(' | ');
  const login = redactSecrets(rawLogin);
  return {
    ok: v.ok && l.ok,
    path: exe,
    version: redactSecrets((v.stdout || v.stderr).trim()),
    login,
    loggedIn: isCodexLoginText(rawLogin),
  };
}

function getCodexMcpStatus() {
  const result = { ok: false, registered: false, toolCount: 0, tools: [], logTail: [], serverPath: null };
  try {
    const raw = fs.existsSync(PATHS.mcpConfig) ? fs.readFileSync(PATHS.mcpConfig, 'utf8') : '';
    const cfg = raw.trim() ? JSON.parse(raw) : {};
    const entry = cfg.mcpServers && cfg.mcpServers.codex;
    if (entry) {
      result.registered = true;
      result.serverPath = Array.isArray(entry.args) ? entry.args[0] : null;
    }
  } catch (e) {
    result.error = redactSecrets(`mcp_config.json lỗi: ${e.message}`);
  }
  try {
    if (fs.existsSync(PATHS.mcpSchemaDir)) {
      result.tools = fs.readdirSync(PATHS.mcpSchemaDir).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
      result.toolCount = result.tools.length;
    }
  } catch {
    // ignore
  }
  if (result.serverPath) {
    const logPath = path.join(path.dirname(result.serverPath), 'server.log');
    try {
      if (fs.existsSync(logPath)) {
        result.logTail = fs
          .readFileSync(logPath, 'utf8')
          .trim()
          .split(/\r?\n/)
          .slice(-20)
          .map((line) => redactSecrets(line));
      }
    } catch {
      // ignore
    }
  }
  result.ok = result.registered && result.toolCount > 0;
  return result;
}

/** Read GitHub HTTPS credential from Git Credential Manager in memory only (never logged or serialized). */
function readGitCredentialGithub(timeoutMs = 5000) {
  return new Promise((resolve) => {
    let stdout = '';
    let settled = false;
    const done = (val) => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };
    let child;
    try {
      child = spawn('git', ['credential', 'fill'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } });
    } catch {
      return done(null);
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      done(null);
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += String(d)));
    child.on('error', () => { clearTimeout(timer); done(null); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return done(null);
      let username = null;
      let password = null;
      for (const line of stdout.split(/\r?\n/)) {
        if (line.startsWith('username=')) username = line.slice(9).trim();
        else if (line.startsWith('password=')) password = line.slice(9).trim();
      }
      done(password ? { username, password } : null);
    });
    child.stdin.end('protocol=https\nhost=github.com\n\n');
  });
}

async function getGhStatus() {
  const gh = resolveGh();
  const [r0, gcm, gitCred] = await Promise.all([
    run(gh, ['auth', 'status']),
    run('cmdkey', ['/list:git:https://github.com']),
    readGitCredentialGithub(),
  ]);
  const gitCredential = /git:https:\/\/github\.com/i.test(gcm.stdout) || Boolean(gitCred && gitCred.password);
  if (r0.error && /ENOENT/.test(r0.error)) return { ok: false, installed: false, loggedIn: false, gitCredential };
  let text = `${r0.stdout}\n${r0.stderr}`;
  let m = text.match(/Logged in to \S+ account (\S+)/i) || text.match(/Logged in to \S+ as (\S+)/i);
  let viaGitCredential = false;
  if (!m && gitCred && gitCred.password) {
    const r1 = await run(gh, ['auth', 'status'], 10000, { GH_TOKEN: gitCred.password });
    text = `${r1.stdout}\n${r1.stderr}`;
    m = text.match(/Logged in to \S+ account (\S+)/i) || text.match(/Logged in to \S+ as (\S+)/i);
    if (m) viaGitCredential = true;
  }
  return {
    ok: true,
    installed: true,
    path: gh,
    loggedIn: Boolean(m),
    viaGitCredential,
    account: m ? redactSecrets(m[1]) : gitCred && gitCred.username ? redactSecrets(gitCred.username) : null,
    gitCredential,
  };
}

function resolveGh() {
  const candidates = [
    path.join(LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'gh.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'GitHub CLI', 'gh.exe'),
  ];
  const pkgRoot = path.join(LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
  try {
    for (const d of fs.readdirSync(pkgRoot)) if (/^GitHub\.cli_/i.test(d)) candidates.push(path.join(pkgRoot, d, 'bin', 'gh.exe'));
  } catch {
    // ignore
  }
  return candidates.find((c) => fs.existsSync(c)) || 'gh';
}

function vscdbPath(appDirName) {
  if (appDirName && path.isAbsolute(appDirName) && appDirName.endsWith('.vscdb')) {
    return appDirName;
  }
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, String(appDirName || ''), 'User', 'globalStorage', 'state.vscdb');
}

const VSCDB_NEEDLE = Buffer.from('antigravityUnifiedStateSync.oauthToken', 'utf8');
const VSCDB_CHUNK_SIZE = 64 * 1024;
const VSCDB_OVERLAP = 64;

/**
 * Async chunked check for presence of the sign-in key in an Electron app's state DB
 * without loading the entire SQLite file into memory (64KB chunks + 64-byte tail overlap).
 */
async function appSignedIn(appDirName) {
  let fh = null;
  try {
    const file = vscdbPath(appDirName);
    fh = await fs.promises.open(file, 'r');
    const buf = Buffer.allocUnsafe(VSCDB_OVERLAP + VSCDB_CHUNK_SIZE);
    let carry = 0;
    let position = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, carry, VSCDB_CHUNK_SIZE, position);
      if (bytesRead <= 0) break;
      const slice = buf.subarray(0, carry + bytesRead);
      if (slice.includes(VSCDB_NEEDLE)) return true;
      position += bytesRead;
      const nextCarry = Math.min(VSCDB_OVERLAP, slice.length);
      slice.copy(buf, 0, slice.length - nextCarry, slice.length);
      carry = nextCarry;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fh) {
      await fh.close().catch(() => {});
    }
  }
}

function codexIdeExtension() {
  const roots = [path.join(HOME, '.vscode', 'extensions'), path.join(HOME, '.antigravity-ide', 'extensions'), path.join(HOME, '.antigravity', 'extensions')];
  for (const r of roots) {
    try {
      if (fs.readdirSync(r).some((d) => /^openai\.chatgpt-/i.test(d))) return true;
    } catch {
      // ignore
    }
  }
  return false;
}

function codexDesktopInstalled() {
  try {
    return fs.readdirSync(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'WindowsApps')).some((d) => /^OpenAI\.Codex_/i.test(d));
  } catch {
    return fs.existsSync(path.join(LOCALAPPDATA, 'OpenAI', 'Codex'));
  }
}

/** Sign-in state per surface (IDE / Agent app / CLI) for each provider. */
function buildSurfaces(opts = {}) {
  const { agy, byomAccounts, byomGateway, codex, gh, ideSignedIn, agentSignedIn } = opts;
  const gptConnected = Boolean(byomAccounts && byomAccounts.ok && byomAccounts.accounts.some((a) => a.status === 'connected'));
  const ide = ideSignedIn !== undefined ? Boolean(ideSignedIn) : fs.existsSync(vscdbPath('Antigravity IDE'));
  const agent = agentSignedIn !== undefined ? Boolean(agentSignedIn) : fs.existsSync(vscdbPath('Antigravity'));
  const cli = Boolean(agy && agy.nick1Logged);
  const g = byomGateway || {};
  return {
    antigravity: { ide, agent, cli },
    claude: { ide, agent, cli },
    chatgpt: { ide: gptConnected && Boolean(g.ideInSync), agent: gptConnected && Boolean(g.agentHook), cli: gptConnected && Boolean(g.cliInSync), connected: gptConnected },
    codex: { ide: Boolean(codex && codex.loggedIn) && codexIdeExtension(), agent: Boolean(codex && codex.loggedIn) && codexDesktopInstalled(), cli: Boolean(codex && codex.loggedIn), ideInstalled: codexIdeExtension(), agentInstalled: codexDesktopInstalled() },
    github: { ide: Boolean(gh && gh.gitCredential), agent: Boolean(gh && gh.loggedIn), cli: Boolean(gh && gh.loggedIn) },
  };
}

/* ---------- multi-nick catalog ---------- */

const DEFAULT_CODEX_MODELS = [
  { id: 'gpt-6.2-sol-high', displayName: 'GPT-6.2-Sol (High)' },
  { id: 'gpt-6.2-sol-medium', displayName: 'GPT-6.2-Sol (Medium)' },
  { id: 'gpt-6.2-astra-high', displayName: 'GPT-6.2-Astra (High)' },
  { id: 'gpt-6.1-sol-high', displayName: 'GPT-6.1-Sol (High)' },
  { id: 'gpt-5.6-sol-medium', displayName: 'GPT-5.6-Sol (Medium)' },
];

function normalizeCatalogModel(m) {
  const quotaRemaining = m.quotaRemaining ?? null;
  const weeklyRemaining = m.weeklyRemaining ?? null;
  return {
    id: m.id,
    displayName: m.displayName || m.id,
    provider: m.provider || store.providerOf(m.id),
    quotaRemaining,
    quotaPercent: m.quotaPercent !== undefined ? m.quotaPercent : store.parsePercent(quotaRemaining),
    quotaResets: m.quotaResets || null,
    weeklyRemaining,
    weeklyPercent: m.weeklyPercent !== undefined ? m.weeklyPercent : store.parsePercent(weeklyRemaining),
    weeklyResets: m.weeklyResets || null,
  };
}

function filterNickAvailableModels(models) {
  return models.filter((m) => {
    if (m.quotaPercent !== null && m.quotaPercent <= 0) return false;
    if (m.weeklyPercent != null && m.weeklyPercent <= 0) return false;
    return true;
  });
}

function applyQuotaToNativeModels(baseModels, quota, clearWhenMissing = false) {
  if (!quota || !quota.ok) {
    if (!clearWhenMissing) return baseModels;
    return baseModels.map((m) =>
      normalizeCatalogModel({
        id: m.id,
        displayName: m.displayName,
        provider: m.provider,
        quotaRemaining: null,
        quotaResets: null,
        weeklyRemaining: null,
        weeklyResets: null,
      })
    );
  }
  const gem = pickQuotaBuckets(quota, /gemini/i);
  const third = pickQuotaBuckets(quota, /claude|gpt/i);
  return baseModels.map((m) => {
    const q = /claude|opus|sonnet/i.test(m.id) ? third : /gemini/i.test(m.id) ? gem : null;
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

function matchByomApiModels(allByomModels, nick) {
  const rawIds = Array.isArray(nick.modelIds) ? nick.modelIds.map((x) => String(x || '').trim()).filter(Boolean) : [];
  const pid = nick.byomProviderId ? String(nick.byomProviderId).trim().toLowerCase() : '';
  return allByomModels.filter((m) => {
    const mid = String(m.id || '').toLowerCase();
    for (const rawTarget of rawIds) {
      const target = rawTarget.toLowerCase();
      const slug = target.replace(/^byom\//, '').split('/').pop();
      if (mid === target || mid === `byom/${target}`) return true;
      if (slug && (mid === `byom/${slug}` || mid.startsWith(`byom/${slug}-`))) return true;
    }
    if (pid && !rawIds.length) {
      if (mid.startsWith(`byom/${pid}/`) || mid.startsWith(`byom/${pid}-`) || mid.includes(pid)) return true;
    }
    return false;
  });
}

async function resolveNickCatalog(savedNicks = [], modelsPayload = null, options = {}) {
  const savedList = savedNicks === null ? store.loadNicks() : Array.isArray(savedNicks) ? savedNicks : [];
  const savedById = new Map(savedList.filter((n) => n && n.id).map((n) => [n.id, n]));

  let capturedAt = null;
  let allModels = [];
  if (modelsPayload !== null && modelsPayload !== undefined) {
    const rawArr = Array.isArray(modelsPayload) ? modelsPayload : Array.isArray(modelsPayload.models) ? modelsPayload.models : [];
    capturedAt = !Array.isArray(modelsPayload) && modelsPayload.capturedAt ? modelsPayload.capturedAt : null;
    allModels = rawArr.map(normalizeCatalogModel);
  } else {
    const loaded = store.loadModels();
    capturedAt = loaded.capturedAt || null;
    allModels = loaded.models.map(normalizeCatalogModel);
    if (!allModels.some((m) => String(m.id).startsWith('byom/'))) {
      const fb = byomFallback(store.FILES.models).map(normalizeCatalogModel);
      allModels.push(...fb);
    }
  }

  const nativeAgModels = allModels.filter((m) => !String(m.id).startsWith('byom/'));
  const allByomModels = allModels.filter((m) => String(m.id).startsWith('byom/'));
  const gptByomModels = allByomModels.filter((m) => /^byom\/gpt-/i.test(String(m.id)));

  const [ideSigned, agentSigned, byom] = await Promise.all([
    typeof options.agDefaultLoggedIn === 'boolean' ? Promise.resolve(options.agDefaultLoggedIn) : appSignedIn('Antigravity IDE'),
    typeof options.agDefaultLoggedIn === 'boolean' ? Promise.resolve(options.agDefaultLoggedIn) : appSignedIn('Antigravity'),
    options.byomAccounts ? Promise.resolve(options.byomAccounts) : getByomAccounts(),
  ]);

  const agLoggedIn =
    typeof options.agDefaultLoggedIn === 'boolean'
      ? options.agDefaultLoggedIn
      : Boolean(fs.existsSync(PATHS.agyOauthToken) || ideSigned || agentSigned);

  const catalog = [];
  const seenIds = new Set();

  // 1. Default Antigravity profile
  const savedAgDefault = savedById.get('ag-default');
  seenIds.add('ag-default');
  catalog.push({
    id: 'ag-default',
    label: (savedAgDefault && savedAgDefault.label) || 'Antigravity Chính',
    provider: 'antigravity',
    authMode: 'ag-default',
    builtIn: true,
    profileDir: null,
    byomAccountId: null,
    byomProviderId: null,
    gcpProject: null,
    email: (savedAgDefault && savedAgDefault.email) || null,
    loggedIn: agLoggedIn,
    canPin: agLoggedIn,
    pinReason: 'Phiên Antigravity mặc định',
    capturedAt,
    models: nativeAgModels,
    availableModels: agLoggedIn ? filterNickAvailableModels(nativeAgModels) : [],
  });

  // 2. Auto-discovered ChatGPT pool accounts from agy-byom
  const byomAccounts = byom && byom.ok && Array.isArray(byom.accounts) ? byom.accounts : [];
  for (const acc of byomAccounts) {
    if (!acc || !acc.id) continue;
    const nickId = `gpt-${acc.id}`;
    seenIds.add(nickId);
    const savedMatch = savedById.get(nickId);
    const customLabel = savedMatch && savedMatch.label ? savedMatch.label : null;
    const loggedIn = acc.status === 'connected';
    const canPin = loggedIn;
    catalog.push({
      id: nickId,
      label: customLabel || `${acc.name || acc.email || acc.id} (${acc.planType || 'GPT'})`,
      provider: 'chatgpt',
      authMode: 'byom-chatgpt',
      builtIn: true,
      profileDir: null,
      byomAccountId: acc.id,
      byomProviderId: null,
      gcpProject: null,
      email: acc.email || null,
      loggedIn,
      canPin,
      pinReason: acc.active ? 'Đang active trong pool agy-byom' : 'Tự chuyển active qua agy-byom chatgpt use khi giao việc',
      capturedAt,
      models: gptByomModels,
      availableModels: loggedIn && canPin ? filterNickAvailableModels(gptByomModels) : [],
    });
  }

  // 3. Saved custom multi-nick profiles
  const codexExe = options.codexExe !== undefined ? options.codexExe : resolveCodexBin();
  const agyExe = options.agyExe !== undefined ? options.agyExe : resolveExe(PATHS.agy, 'agy');
  const remainingSaved = savedList.filter((n) => n && n.id && !seenIds.has(n.id));

  const resolvedCustom = await Promise.all(
    remainingSaved.map(async (nick) => {
      const authMode = nick.authMode || 'codex-home';

      if (authMode === 'codex-home') {
        const profileDir = nick.profileDir || store.nickProfileDir(nick.id);
        let loggedIn = false;
        if (typeof options.checkCodexLogin === 'function') {
          loggedIn = Boolean(await options.checkCodexLogin(profileDir, nick));
        } else if (codexExe) {
          const r = await run(codexExe, ['login', 'status'], 10000, { CODEX_HOME: profileDir });
          loggedIn = r.ok && isCodexLoginText(`${r.stdout}\n${r.stderr}`);
        } else {
          loggedIn = fs.existsSync(path.join(profileDir, 'auth.json'));
        }
        const canPin = loggedIn;
        const codexModels = gptByomModels.length
          ? gptByomModels.map((m) =>
              normalizeCatalogModel({
                ...m,
                id: String(m.id).replace(/^byom\//, ''),
                provider: 'gpt',
              })
            )
          : DEFAULT_CODEX_MODELS.map((m) => normalizeCatalogModel({ ...m, provider: 'gpt' }));
        return {
          id: nick.id,
          label: nick.label || nick.id,
          provider: nick.provider || 'codex',
          authMode: 'codex-home',
          builtIn: false,
          profileDir,
          byomAccountId: null,
          byomProviderId: null,
          gcpProject: null,
          email: nick.email || null,
          loggedIn,
          canPin,
          pinReason: loggedIn ? 'Cô lập qua CODEX_HOME riêng' : 'Chưa đăng nhập CODEX_HOME này',
          capturedAt,
          models: codexModels,
          availableModels: loggedIn && canPin ? filterNickAvailableModels(codexModels) : [],
        };
      }

      if (authMode === 'byom-api') {
        const matched = matchByomApiModels(allByomModels, nick);
        const loggedIn = matched.length > 0;
        const canPin = loggedIn;
        return {
          id: nick.id,
          label: nick.label || nick.id,
          provider: nick.provider || 'antigravity',
          authMode: 'byom-api',
          builtIn: false,
          profileDir: null,
          byomAccountId: null,
          byomProviderId: nick.byomProviderId || null,
          gcpProject: null,
          email: nick.email || null,
          loggedIn,
          canPin,
          pinReason: 'Ghim qua route model riêng trên agy-byom',
          capturedAt,
          models: matched,
          availableModels: loggedIn && canPin ? filterNickAvailableModels(matched) : [],
        };
      }

      if (authMode === 'ag-adc') {
        const profileDir = nick.profileDir || store.nickProfileDir(nick.id);
        const gcpProject = nick.gcpProject ? String(nick.gcpProject).trim() : null;
        const adcFile = path.join(profileDir, 'application_default_credentials.json');
        const loggedIn = fs.existsSync(adcFile);
        const canPin = loggedIn && Boolean(gcpProject);
        let adcModels = nativeAgModels;
        if (loggedIn && gcpProject) {
          let adcQuota = null;
          if (typeof options.checkAdcQuota === 'function') {
            adcQuota = await options.checkAdcQuota(profileDir, gcpProject, nick);
          } else {
            const r = await run(agyExe, ['-p', '/usage', '--output-format', 'json'], 15000, {
              CLOUDSDK_CONFIG: profileDir,
              AGY_ADC_AUTH: 'true',
              GOOGLE_CLOUD_QUOTA_PROJECT: gcpProject,
            });
            const json = tryParseJson(r.stdout);
            adcQuota = json ? parseAgyUsage(json) : null;
          }
          adcModels = applyQuotaToNativeModels(nativeAgModels, adcQuota, modelsPayload === null);
        }
        const pinReason = !loggedIn
          ? 'Chưa đăng nhập ADC (thiếu application_default_credentials.json)'
          : !gcpProject
          ? 'Thiếu GCP Project ID để cô lập quota ADC'
          : 'Cô lập qua CLOUDSDK_CONFIG + GOOGLE_CLOUD_QUOTA_PROJECT';
        return {
          id: nick.id,
          label: nick.label || nick.id,
          provider: nick.provider || 'antigravity',
          authMode: 'ag-adc',
          builtIn: false,
          profileDir,
          byomAccountId: null,
          byomProviderId: null,
          gcpProject,
          email: nick.email || null,
          loggedIn,
          canPin,
          pinReason,
          capturedAt,
          models: adcModels,
          availableModels: loggedIn && canPin ? filterNickAvailableModels(adcModels) : [],
        };
      }

      if (authMode === 'byom-chatgpt') {
        const acc = nick.byomAccountId ? byomAccounts.find((x) => x.id === nick.byomAccountId) : null;
        const loggedIn = Boolean(acc && acc.status === 'connected');
        const canPin = loggedIn;
        return {
          id: nick.id,
          label: nick.label || nick.id,
          provider: 'chatgpt',
          authMode: 'byom-chatgpt',
          builtIn: false,
          profileDir: null,
          byomAccountId: nick.byomAccountId || null,
          byomProviderId: null,
          gcpProject: null,
          email: (acc && acc.email) || nick.email || null,
          loggedIn,
          canPin,
          pinReason: loggedIn
            ? acc.active
              ? 'Đang active trong pool agy-byom'
              : 'Tự chuyển active qua agy-byom chatgpt use khi giao việc'
            : 'Chưa kết nối trong pool agy-byom',
          capturedAt,
          models: gptByomModels,
          availableModels: loggedIn && canPin ? filterNickAvailableModels(gptByomModels) : [],
        };
      }

      // ag-windows-user or any un-isolated profile
      const winRoot = nick.profileDir || PATHS.nick2Root || '';
      const loggedIn = Boolean(winRoot && fs.existsSync(path.join(winRoot, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')));
      return {
        id: nick.id,
        label: nick.label || nick.id,
        provider: nick.provider || 'antigravity',
        authMode: authMode === 'ag-windows-user' ? 'ag-windows-user' : authMode,
        builtIn: false,
        profileDir: nick.profileDir || null,
        byomAccountId: null,
        byomProviderId: null,
        gcpProject: null,
        email: nick.email || null,
        loggedIn,
        canPin: false,
        pinReason: 'Windows dùng chung keyring gemini:antigravity cho cùng OS user; cần dùng ADC hoặc API key riêng để ghim độc lập',
        capturedAt,
        models: nativeAgModels,
        availableModels: [],
      };
    })
  );

  catalog.push(...resolvedCustom);
  return catalog;
}

async function getAllStatus() {
  const [agy, agyQuota, byomAccounts, byomGateway, codex, gh, ideSignedIn, agentSignedIn] = await Promise.all([
    getAgyVersion(),
    getAgyQuota(),
    getByomAccounts(),
    getByomGateway(),
    getCodexStatus(),
    getGhStatus(),
    appSignedIn('Antigravity IDE'),
    appSignedIn('Antigravity'),
  ]);
  const surfaces = buildSurfaces({ agy, byomAccounts, byomGateway, codex, gh, ideSignedIn, agentSignedIn });
  return { checkedAt: new Date().toISOString(), agy, agyQuota, byomAccounts, byomGateway, codex, gh, surfaces, codexMcp: getCodexMcpStatus() };
}

module.exports = {
  PATHS,
  redactSecrets,
  tryParseJson,
  parseByomAccounts,
  parseAgyUsage,
  resolveCodexBin,
  getAgyVersion,
  getAgyQuota,
  refreshModelsLive,
  getByomAccounts,
  getByomGateway,
  getCodexStatus,
  getCodexMcpStatus,
  appSignedIn,
  resolveNickCatalog,
  getAllStatus,
  buildSurfaces,
  resolveGh,
  readGitCredentialGithub,
};
