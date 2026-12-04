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
        if (m && String(m.id).startsWith('byom/')) {
          byId.set(m.id, {
            id: m.id,
            displayName: m.displayName || m.id,
            quotaRemaining: null,
            quotaResets: null,
            weeklyRemaining: null,
            weeklyResets: null,
          });
        }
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
  const rawPool = json.pool && typeof json.pool === 'object' ? json.pool : null;
  return {
    ok: true,
    accounts: accounts.map((a) => ({
      id: String(a.id || ''),
      email: String(a.email || ''),
      name: String(a.name || ''),
      authMode: String(a.authMode || ''),
      planType: String(a.planType || ''),
      status: String(a.status || ''),
      active: Boolean(a.active),
      priority: typeof a.priority === 'number' && Number.isFinite(a.priority) ? a.priority : null,
      expiresAt: typeof a.expiresAt === 'number' ? new Date(a.expiresAt).toISOString() : typeof a.expiresAt === 'string' && a.expiresAt ? a.expiresAt : null,
      updatedAt: typeof a.updatedAt === 'number' ? new Date(a.updatedAt).toISOString() : typeof a.updatedAt === 'string' && a.updatedAt ? a.updatedAt : null,
    })),
    pool: rawPool
      ? {
          strategy: String(rawPool.strategy || ''),
          stickyLimit: Number(rawPool.stickyLimit) || null,
        }
      : null,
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
  const ag = json.antigravity && typeof json.antigravity === 'object' ? json.antigravity : {};
  const gwSource = json.gateway || json.server;
  return {
    ok: true,
    inSync: typeof ag.inSync === 'boolean' ? ag.inSync : null,
    endpointBase: typeof ag.endpointBase === 'string' && ag.endpointBase ? redactSecrets(ag.endpointBase) : null,
    gateway: gwSource ? { ok: Boolean(gwSource.ok ?? true) } : null,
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
  { id: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol' },
  { id: 'gpt-6.2-astra', displayName: 'GPT-6.2-Astra' },
  { id: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra' },
  { id: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol' },
  { id: 'gpt-6-sol', displayName: 'GPT-6-Sol' },
];

const DEFAULT_AG_MODELS = [
  { id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)', provider: 'gemini' },
  { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', provider: 'gemini' },
  { id: 'gemini-4-carbon-high', displayName: 'Gemini 4 Carbon (High)', provider: 'gemini' },
];

const EFFORT_SUFFIXES = ['low', 'medium', 'high', 'xhigh'];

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

function makeNullQuotaModel(id, displayName, provider) {
  return {
    id,
    displayName: displayName || id,
    provider: provider || store.providerOf(id),
    quotaRemaining: null,
    quotaPercent: null,
    quotaResets: null,
    weeklyRemaining: null,
    weeklyPercent: null,
    weeklyResets: null,
  };
}

function parseCodexDebugModels(stdout) {
  if (!stdout || typeof stdout !== 'string') return null;
  let parsed = null;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    const arrStart = stdout.indexOf('[');
    const arrEnd = stdout.lastIndexOf(']');
    const objStart = stdout.indexOf('{');
    const objEnd = stdout.lastIndexOf('}');
    if (arrStart >= 0 && arrEnd > arrStart && (objStart < 0 || arrStart < objStart)) {
      try {
        parsed = JSON.parse(stdout.slice(arrStart, arrEnd + 1));
      } catch {
        parsed = null;
      }
    } else if (objStart >= 0 && objEnd > objStart) {
      try {
        parsed = JSON.parse(stdout.slice(objStart, objEnd + 1));
      } catch {
        parsed = null;
      }
    }
  }
  if (!parsed) return null;
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.models)
    ? parsed.models
    : Array.isArray(parsed.data)
    ? parsed.data
    : null;
  if (!list || !list.length) return null;
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (item && typeof item === 'object' && item.visibility === 'hide') continue;
    const id =
      typeof item === 'string'
        ? item.trim()
        : item && typeof item === 'object'
        ? String(item.id || item.slug || item.model || item.name || '').trim()
        : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const displayName =
      item && typeof item === 'object'
        ? String(item.displayName || item.display_name || item.title || item.label || id).trim()
        : id;
    const prov = store.providerOf(id);
    out.push(makeNullQuotaModel(id, displayName, prov === 'other' ? 'gpt' : prov));
  }
  return out.length ? out : null;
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
    return baseModels.map((m) => makeNullQuotaModel(m.id, m.displayName, m.provider));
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

const verifySafeNickPath = store.verifySafeNickPath;

function inspectNickProfileDir(nick) {
  let candidate;
  try {
    candidate = nick.profileDir && String(nick.profileDir).trim() ? String(nick.profileDir).trim() : store.nickProfileDir(nick.id);
  } catch (e) {
    return { ok: false, profileDir: null, realKey: null, reason: redactSecrets(e.message) };
  }

  const resolvedNicksRoot = path.resolve(store.DATA_DIR, 'nicks');
  try {
    const effectiveRealDir = verifySafeNickPath(resolvedNicksRoot, candidate);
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
}

function getDeclaredByomRoutes(nick) {
  if (!Array.isArray(nick.modelIds)) return [];
  const routes = [];
  const seen = new Set();
  for (const raw of nick.modelIds) {
    const trimmed = String(raw || '').trim().toLowerCase();
    if (!trimmed) continue;
    const canonical = trimmed.startsWith('byom/') ? trimmed : `byom/${trimmed}`;
    if (!seen.has(canonical)) {
      seen.add(canonical);
      routes.push(canonical);
    }
  }
  return routes;
}

/**
 * Expand exact BYOM route IDs and standard effort variants (`-low|-medium|-high|-xhigh`) only.
 * Arbitrary prefixes/slugs (e.g. `byom/foo-other`) are strictly excluded.
 */
function expandByomRouteSet(declaredRoutes) {
  const allowed = new Set();
  for (const declared of declaredRoutes) {
    allowed.add(declared);
    for (const eff of EFFORT_SUFFIXES) {
      allowed.add(`${declared}-${eff}`);
    }
  }
  return allowed;
}

function stripEffortSuffix(routeIdLower) {
  return String(routeIdLower || '')
    .trim()
    .toLowerCase()
    .replace(/^byom\//, '')
    .replace(/-(?:low|medium|high|xhigh)$/, '');
}

/**
 * Inspect safe model route metadata from agy-byom's config.json (never reading API keys/headers)
 * to distinguish `chatgpt-sub` pool routes from custom BYOM API provider routes.
 */
function readByomGatewayRouteConfig(modelsPayload, options = {}) {
  let cfg = null;
  if (options.byomConfig && typeof options.byomConfig === 'object') {
    cfg = options.byomConfig;
  } else {
    const defaultRoaming = path.join(HOME, 'AppData', 'Roaming');
    const currentAppData = process.env.APPDATA || defaultRoaming;
    const customAppData = path.resolve(currentAppData).toLowerCase() !== path.resolve(defaultRoaming).toLowerCase();
    const shouldReadDisk =
      options.byomConfigPath !== undefined ||
      modelsPayload === null ||
      modelsPayload === undefined ||
      customAppData;
    if (shouldReadDisk) {
      const cfgPath = options.byomConfigPath || path.join(currentAppData, 'agy-byom', 'config.json');
      if (cfgPath && fs.existsSync(cfgPath)) {
        try {
          cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        } catch {
          cfg = null;
        }
      }
    }
  }

  if (!cfg || !Array.isArray(cfg.providers)) {
    return { hasConfig: false, chatgptSubRoutes: new Set(), customApiRoutes: new Set(), slugMeta: new Map() };
  }

  const chatgptSubRoutes = new Set();
  const customApiRoutes = new Set();
  const slugMeta = new Map();

  for (const pr of cfg.providers) {
    if (!pr || typeof pr !== 'object') continue;
    const pid = String(pr.id || '').trim();
    const plabel = String(pr.label || pr.name || pid).trim();
    const models = Array.isArray(pr.models) ? pr.models : [];
    for (const m of models) {
      if (!m || typeof m !== 'object') continue;
      const rawAlias = String(m.alias || m.id || '').trim().toLowerCase().replace(/^byom\//, '');
      if (!rawAlias) continue;
      const baseRoute = `byom/${rawAlias}`;
      const expanded = expandByomRouteSet([baseRoute]);
      if (pid === 'chatgpt-sub') {
        for (const r of expanded) chatgptSubRoutes.add(r);
      } else {
        for (const r of expanded) customApiRoutes.add(r);
        slugMeta.set(rawAlias, { providerId: pid || null, label: plabel || rawAlias });
      }
    }
  }

  return { hasConfig: true, chatgptSubRoutes, customApiRoutes, slugMeta };
}

function inferNickProviderFromModels(models) {
  const joined = models.map((m) => String(m.id || '').toLowerCase()).join(' ');
  if (/claude|opus|sonnet/.test(joined)) return 'claude';
  if (/gpt|openai/.test(joined)) return 'chatgpt';
  return 'antigravity';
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
  const gwRouteCfg = readByomGatewayRouteConfig(modelsPayload, options);

  // Collect all routes claimed by saved `byom-api` nicks + non-`chatgpt-sub` gateway providers
  const claimedBySavedApiRoutes = new Set();
  const claimedByApiRoutes = new Set(gwRouteCfg.customApiRoutes);

  for (const sn of savedList) {
    if (!sn || (sn.authMode || 'codex-home') !== 'byom-api') continue;
    const expanded = expandByomRouteSet(getDeclaredByomRoutes(sn));
    for (const r of expanded) {
      claimedBySavedApiRoutes.add(r);
      claimedByApiRoutes.add(r);
    }
  }

  if (gwRouteCfg.hasConfig && gwRouteCfg.chatgptSubRoutes.size > 0) {
    for (const m of allByomModels) {
      const mid = String(m.id || '').trim().toLowerCase();
      if (!gwRouteCfg.chatgptSubRoutes.has(mid)) {
        claimedByApiRoutes.add(mid);
      }
    }
  }

  // ChatGPT pool (`byom-chatgpt`) strictly excludes all `claimedByApiRoutes` and sets null quotas.
  const gptByomModels = allByomModels
    .filter((m) => {
      const mid = String(m.id || '').trim().toLowerCase();
      if (claimedByApiRoutes.has(mid)) return false;
      if (gwRouteCfg.hasConfig && gwRouteCfg.chatgptSubRoutes.size > 0) {
        return gwRouteCfg.chatgptSubRoutes.has(mid);
      }
      return /^byom\/gpt-/i.test(mid);
    })
    .map((m) => makeNullQuotaModel(m.id, m.displayName, 'gpt'));

  const gptPoolRouteIds = new Set(gptByomModels.map((m) => String(m.id || '').trim().toLowerCase()));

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

  // 1. Default Antigravity profile (Slot #1)
  const legacyAgDefault = savedList.find((n) => n && n.id !== 'ag-default' && n.authMode === 'ag-default');
  if (legacyAgDefault) seenIds.add(legacyAgDefault.id);
  const savedAgDefault = savedById.get('ag-default') || legacyAgDefault;
  seenIds.add('ag-default');
  catalog.push({
    id: 'ag-default',
    label: (savedAgDefault && savedAgDefault.label) || 'Antigravity #1 (Chính)',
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
    pinReason: 'Phiên Antigravity mặc định (Acc #1)',
    capturedAt,
    models: nativeAgModels,
    availableModels: agLoggedIn ? filterNickAvailableModels(nativeAgModels) : [],
  });

  // 1b. Default Codex CLI profile (Slot #1: ~/.codex)
  const codexExe = options.codexExe !== undefined ? options.codexExe : resolveCodexBin();
  const legacyCodexDefault = savedList.find((n) => n && n.id !== 'codex-default' && n.authMode === 'codex-default');
  if (legacyCodexDefault) seenIds.add(legacyCodexDefault.id);
  const shouldIncludeCodexDefault =
    modelsPayload === null ||
    modelsPayload === undefined ||
    options.includeCodexDefault === true ||
    typeof options.codexDefaultLoggedIn === 'boolean' ||
    savedById.has('codex-default') ||
    Boolean(legacyCodexDefault);

  if (shouldIncludeCodexDefault) {
    seenIds.add('codex-default');
    const savedCxDefault = savedById.get('codex-default') || legacyCodexDefault;
    let cxDefaultLogged = false;
    let cxDefaultModels = null;
    if (typeof options.codexDefaultLoggedIn === 'boolean') {
      cxDefaultLogged = options.codexDefaultLoggedIn;
    } else if (codexExe) {
      const lr = await run(codexExe, ['login', 'status'], 10000);
      cxDefaultLogged = lr.ok && isCodexLoginText(`${lr.stdout}\n${lr.stderr}`);
    } else {
      cxDefaultLogged = fs.existsSync(path.join(HOME, '.codex', 'auth.json'));
    }

    if (typeof options.checkCodexModels === 'function') {
      const customList = await options.checkCodexModels(null, { id: 'codex-default', authMode: 'codex-default' });
      if (Array.isArray(customList) && customList.length) {
        cxDefaultModels = customList.map((m) =>
          typeof m === 'string' ? makeNullQuotaModel(m, m, 'gpt') : makeNullQuotaModel(m.id, m.displayName || m.id, 'gpt')
        );
      }
    } else if (cxDefaultLogged && codexExe && (modelsPayload === null || modelsPayload === undefined)) {
      const mr = await run(codexExe, ['debug', 'models'], 8000);
      if (mr.ok) cxDefaultModels = parseCodexDebugModels(mr.stdout);
    }
    if (!cxDefaultModels || !cxDefaultModels.length) {
      cxDefaultModels = DEFAULT_CODEX_MODELS.map((m) => makeNullQuotaModel(m.id, m.displayName, 'gpt'));
    }

    catalog.push({
      id: 'codex-default',
      label: (savedCxDefault && savedCxDefault.label) || 'Codex #1 (Chính)',
      provider: 'codex',
      authMode: 'codex-default',
      builtIn: true,
      profileDir: null,
      byomAccountId: null,
      byomProviderId: null,
      gcpProject: null,
      email: (savedCxDefault && savedCxDefault.email) || null,
      loggedIn: cxDefaultLogged,
      canPin: cxDefaultLogged,
      pinReason: cxDefaultLogged ? 'Phiên Codex CLI mặc định (~/.codex · Acc #1)' : 'Chưa đăng nhập Codex #1',
      capturedAt,
      models: cxDefaultModels,
      availableModels: cxDefaultLogged ? filterNickAvailableModels(cxDefaultModels) : [],
    });
  }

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
  const agyExe = options.agyExe !== undefined ? options.agyExe : resolveExe(PATHS.agy, 'agy');
  const remainingSaved = savedList.filter((n) => n && n.id && !seenIds.has(n.id));

  // Pre-inspect profile directories, duplicate realProfileDir, matched/declared byom-api routes, and shared gcpProject
  const profileCheckById = new Map();
  const realProfileOwners = new Map();
  const byomMatchedById = new Map();
  const byomRouteOwners = new Map();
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
    if (mode === 'byom-api') {
      const declared = getDeclaredByomRoutes(nick);
      const allowedSet = expandByomRouteSet(declared);
      const matched = allByomModels.filter((m) => allowedSet.has(String(m.id || '').trim().toLowerCase()));
      byomMatchedById.set(nick.id, { declared, allowedSet, matched });
      // Track ownership on matched routes (and declared base routes when unmatched) to detect route collisions
      const keysToClaim = matched.length
        ? matched.map((m) => String(m.id || '').trim().toLowerCase())
        : declared;
      for (const routeId of keysToClaim) {
        if (!byomRouteOwners.has(routeId)) byomRouteOwners.set(routeId, new Set());
        byomRouteOwners.get(routeId).add(nick.id);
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
        let codexModels = null;

        if (pCheck.ok) {
          if (typeof options.checkCodexLogin === 'function') {
            loggedIn = Boolean(await options.checkCodexLogin(pCheck.profileDir, nick));
          } else if (codexExe) {
            const r = await run(codexExe, ['login', 'status'], 10000, { CODEX_HOME: pCheck.profileDir });
            loggedIn = r.ok && isCodexLoginText(`${r.stdout}\n${r.stderr}`);
          } else {
            loggedIn = fs.existsSync(path.join(pCheck.profileDir, 'auth.json'));
          }

          if (typeof options.checkCodexModels === 'function') {
            const customList = await options.checkCodexModels(pCheck.profileDir, nick);
            if (Array.isArray(customList) && customList.length) {
              codexModels = customList.map((m) =>
                typeof m === 'string' ? makeNullQuotaModel(m, m, 'gpt') : makeNullQuotaModel(m.id, m.displayName || m.id, 'gpt')
              );
            }
          } else if (codexExe) {
            const mr = await run(codexExe, ['debug', 'models'], 8000, { CODEX_HOME: pCheck.profileDir });
            if (mr.ok) {
              codexModels = parseCodexDebugModels(mr.stdout);
            }
          }
        }

        if (!codexModels || !codexModels.length) {
          codexModels = DEFAULT_CODEX_MODELS.map((m) => makeNullQuotaModel(m.id, m.displayName, 'gpt'));
        }

        const canPin = Boolean(pCheck.ok && !dupProfile && loggedIn);
        const pinReason = !pCheck.ok
          ? pCheck.reason
          : dupProfile
          ? 'Trùng thư mục profileDir thực tế với một nick khác; không thể cô lập CODEX_HOME'
          : loggedIn
          ? 'Cô lập qua CODEX_HOME riêng'
          : 'Chưa đăng nhập CODEX_HOME này';

        return {
          id: nick.id,
          label: nick.label || nick.id,
          provider: nick.provider || 'codex',
          authMode: 'codex-home',
          builtIn: false,
          profileDir: pCheck.profileDir,
          byomAccountId: null,
          byomProviderId: null,
          gcpProject: null,
          email: nick.email || null,
          loggedIn,
          canPin,
          pinReason,
          capturedAt,
          models: codexModels,
          availableModels: canPin ? filterNickAvailableModels(codexModels) : [],
        };
      }

      if (authMode === 'byom-api') {
        const info = byomMatchedById.get(nick.id) || { declared: [], matched: [] };
        const matchedIds = info.matched.map((m) => String(m.id || '').trim().toLowerCase());
        const checkKeys = matchedIds.length ? matchedIds : info.declared;
        const duplicateRoutes = checkKeys.filter((r) => (byomRouteOwners.get(r) || new Set()).size > 1);
        const loggedIn = info.declared.length > 0 && info.matched.length > 0;
        const canPin = loggedIn && duplicateRoutes.length === 0;
        const pinReason =
          duplicateRoutes.length > 0
            ? `Trùng model route (${duplicateRoutes.join(', ')}) với nick byom-api khác; mỗi nick phải có alias riêng`
            : !info.declared.length
            ? 'Chưa khai báo modelIds route riêng cho nick byom-api'
            : loggedIn
            ? 'Ghim qua route model riêng trên agy-byom'
            : 'Chưa thấy route model riêng trên agy-byom (hãy thêm API key hoặc bấm Cập nhật lượt dùng)';
        return {
          id: nick.id,
          label: nick.label || nick.id,
          provider: nick.provider || inferNickProviderFromModels(info.matched),
          authMode: 'byom-api',
          builtIn: false,
          profileDir: null,
          byomAccountId: null,
          byomProviderId: nick.byomProviderId || null,
          gcpProject: null,
          email: nick.email || null,
          loggedIn,
          canPin,
          pinReason,
          capturedAt,
          models: info.matched,
          availableModels: canPin ? filterNickAvailableModels(info.matched) : [],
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

        let adcModels = nativeAgModels;
        if (canPin) {
          let adcQuota = null;
          if (typeof options.checkAdcQuota === 'function') {
            adcQuota = await options.checkAdcQuota(pCheck.profileDir, gcpProject, nick);
          } else {
            const r = await run(agyExe, ['-p', '/usage', '--output-format', 'json'], 15000, {
              CLOUDSDK_CONFIG: pCheck.profileDir,
              AGY_ADC_AUTH: 'true',
              GOOGLE_CLOUD_QUOTA_PROJECT: gcpProject,
            });
            const json = tryParseJson(r.stdout);
            adcQuota = json ? parseAgyUsage(json) : null;
          }
          adcModels = applyQuotaToNativeModels(nativeAgModels, adcQuota, modelsPayload === null);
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
          provider: nick.provider || 'antigravity',
          authMode: 'ag-adc',
          builtIn: false,
          profileDir: pCheck.profileDir,
          byomAccountId: null,
          byomProviderId: null,
          gcpProject,
          email: nick.email || null,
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
        let loggedIn = false;
        if (pCheck.ok) {
          if (typeof options.checkAgProfileLogin === 'function') {
            loggedIn = Boolean(await options.checkAgProfileLogin(pCheck.profileDir, nick));
          } else {
            const vscdb = path.join(pCheck.profileDir, 'User', 'globalStorage', 'state.vscdb');
            loggedIn = await appSignedIn(vscdb);
          }
        }
        const canPin = Boolean(pCheck.ok && !dupProfile && loggedIn);
        const basePool = nativeAgModels.length ? nativeAgModels : DEFAULT_AG_MODELS;
        const profileModels = basePool.map((m) => makeNullQuotaModel(m.id, m.displayName, m.provider));
        const pinReason = !pCheck.ok
          ? pCheck.reason
          : dupProfile
          ? 'Trùng thư mục profileDir thực tế với một nick khác'
          : loggedIn
          ? 'Cửa sổ Antigravity độc lập (--user-data-dir riêng · chạy song song Acc #2)'
          : 'Chưa login Google trong cửa sổ Antigravity #2 (bấm Mở & Login)';

        return {
          id: nick.id,
          label: nick.label || nick.id,
          provider: 'antigravity',
          authMode: 'ag-profile',
          builtIn: false,
          profileDir: pCheck.profileDir,
          byomAccountId: null,
          byomProviderId: null,
          gcpProject: null,
          email: nick.email || null,
          loggedIn,
          canPin,
          pinReason,
          capturedAt,
          models: profileModels,
          availableModels: canPin ? filterNickAvailableModels(profileModels) : [],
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

  // 4. Auto-discover unclaimed non-`chatgpt-sub` BYOM routes so pre-existing BYOM API providers remain selectable
  const unclaimedBySlug = new Map();
  for (const m of allByomModels) {
    const mid = String(m.id || '').trim().toLowerCase();
    if (gptPoolRouteIds.has(mid)) continue;
    if (claimedBySavedApiRoutes.has(mid)) continue;
    if (gwRouteCfg.hasConfig && gwRouteCfg.chatgptSubRoutes.has(mid)) continue;
    const rawSlug = stripEffortSuffix(mid);
    const safeSlug = rawSlug.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34) || 'custom';
    if (!unclaimedBySlug.has(safeSlug)) {
      unclaimedBySlug.set(safeSlug, { rawSlug, models: [] });
    }
    unclaimedBySlug.get(safeSlug).models.push(makeNullQuotaModel(m.id, m.displayName, m.provider));
  }

  for (const [safeSlug, group] of unclaimedBySlug.entries()) {
    let autoId = `byom-${safeSlug}`;
    if (seenIds.has(autoId)) continue;
    seenIds.add(autoId);
    const meta = gwRouteCfg.slugMeta.get(group.rawSlug) || null;
    const baseDisplay = String(group.models[0].displayName || group.rawSlug).replace(/\s*\((?:Low|Medium|High|Extra)\)\s*$/i, '').trim();
    const savedOverride = savedById.get(autoId);
    catalog.push({
      id: autoId,
      label: (savedOverride && savedOverride.label) || (meta && meta.label ? `${meta.label} (BYOM)` : `${baseDisplay} (BYOM)`),
      provider: inferNickProviderFromModels(group.models),
      authMode: 'byom-api',
      builtIn: true,
      profileDir: null,
      byomAccountId: null,
      byomProviderId: (meta && meta.providerId) || null,
      gcpProject: null,
      email: null,
      loggedIn: true,
      canPin: true,
      pinReason: 'Ghim qua route model riêng sẵn có trên agy-byom',
      capturedAt,
      models: group.models,
      availableModels: filterNickAvailableModels(group.models),
    });
  }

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
  verifySafeNickPath,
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
