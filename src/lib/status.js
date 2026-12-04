'use strict';

const crypto = require('node:crypto');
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

const DEFAULT_AG_COCKPIT_MODELS = [
  ...DEFAULT_AG_MODELS,
  { id: 'gemini-3-flash', displayName: 'Gemini 3 Flash', provider: 'gemini' },
  { id: 'claude-opus-5-5-high', displayName: 'Claude Opus 5.5 (High)', provider: 'claude' },
  { id: 'claude-sonnet-5-5-high', displayName: 'Claude Sonnet 5.5 (High)', provider: 'claude' },
];

const VERIFY_GOOGLE_URL = 'https://accounts.google.com/AccountChooser';

const COCKPIT_BUCKET_METRICS = new Set([
  'gemini-5h',
  'gemini-weekly',
  '3p-5h',
  '3p-weekly',
  'claude-5h',
  'claude-weekly',
]);

function cockpitNickId(prefix, accountId) {
  const hash16 = crypto.createHash('sha256').update(String(accountId)).digest('hex').slice(0, 16);
  return `${prefix}-${hash16}`;
}

/**
 * Read non-sensitive account email from Codex `auth.json` (either top-level email field
 * or OIDC `id_token` JWT payload claim). Strictly ignores and discards tokens/keys.
 */
function readCodexAuthEmail(authFileOrDir) {
  if (!authFileOrDir || typeof authFileOrDir !== 'string') return null;
  let file = authFileOrDir;
  try {
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      file = path.join(file, 'auth.json');
    }
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    const direct =
      (typeof raw.email === 'string' && raw.email.trim()) ||
      (raw.user && typeof raw.user.email === 'string' && raw.user.email.trim()) ||
      (raw.account && typeof raw.account.email === 'string' && raw.account.email.trim()) ||
      null;
    if (direct) return direct;
    const idToken = raw.tokens && typeof raw.tokens.id_token === 'string' ? raw.tokens.id_token : '';
    if (idToken) {
      const parts = idToken.split('.');
      if (parts.length >= 2 && parts[1]) {
        const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        if (claims && typeof claims.email === 'string' && claims.email.trim()) {
          return claims.email.trim();
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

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
        // ignore close error
      }
    }
  }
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

function normalizePlanTier(raw, fallback = null) {
  if (raw == null) return fallback;
  const s = String(raw).trim();
  if (!s) return fallback;
  if (/ultra/i.test(s)) return 'ULTRA';
  if (/plus/i.test(s)) return 'PLUS';
  if (/enterprise/i.test(s)) return 'ENTERPRISE';
  if (/team/i.test(s)) return 'TEAM';
  if (/pro|standard-tier/i.test(s)) return 'PRO';
  if (/free/i.test(s)) return 'FREE';
  if (/^api$/i.test(s)) return 'API';
  return s.toUpperCase();
}

/**
 * Read-only metadata reader for Electron `state.vscdb`.
 * Extracts ONLY `email`, `name`, and subscription tier from `antigravityAuthStatus`.
 * Strictly ignores `apiKey`, `oauthToken`, and all credential fields.
 */
function readVscdbAccountMeta(vscdbFile) {
  if (!vscdbFile || typeof vscdbFile !== 'string') return null;
  const target = fs.existsSync(vscdbFile) ? vscdbFile : vscdbPath(vscdbFile);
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

function canonicalizeCockpitModelMetric(metric) {
  const raw = String(metric || '').trim().toLowerCase();
  if (!raw || COCKPIT_BUCKET_METRICS.has(raw)) return '';
  if (/-tiered\b/.test(raw)) return '';
  return raw
    .replace(/\((low|medium|high|xhigh)\)/g, '$1')
    .replace(/^claude-(opus|sonnet)-(\d+)\.(\d+)/, 'claude-$1-$2-$3');
}

function buildAgQuotaGridCells({ g5Pct, g5Iso, gwPct, gwIso, c5Pct, c5Iso, cwPct, cwIso }) {
  const claudeBlocked = Boolean(cwPct !== null && cwPct <= 0 && !c5Iso);
  return [
    { key: 'gemini-5h', label: 'Gemini · 5h', pct: g5Pct, resetAt: g5Iso, blockedByWeekly: false, note: null },
    { key: 'gemini-weekly', label: 'Gemini · Weekly', pct: gwPct, resetAt: gwIso, blockedByWeekly: false, note: null },
    {
      key: 'claude-5h',
      label: 'Claude · 5h',
      pct: claudeBlocked ? null : c5Pct,
      resetAt: c5Iso,
      blockedByWeekly: claudeBlocked,
      note: claudeBlocked ? 'Đã đạt giới hạn tuần' : null,
    },
    { key: 'claude-weekly', label: 'Claude · Weekly', pct: cwPct, resetAt: cwIso, blockedByWeekly: false, note: null },
  ];
}

function buildAgQuotaGridFromModels(nativeAgModels) {
  if (!Array.isArray(nativeAgModels) || !nativeAgModels.length) return null;
  const gemModel =
    nativeAgModels.find((m) => /gemini/i.test(m.id) && (m.quotaPercent !== null || m.weeklyPercent !== null)) ||
    nativeAgModels.find((m) => /gemini/i.test(m.id)) ||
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
          readyState: 'ready',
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
          readyState: 'ready',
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
          readyState: 'needs_verification',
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
          name: 'Codex Plus',
          planTier: 'PLUS',
          isCurrent: true,
          readyState: 'ready',
          lastSwitchedAt: isoAgoMin(45),
          lastRefreshedAt: isoAgoMin(3),
          shortPct: 64,
          shortResetAt: cxShortIso,
          weeklyPct: 72,
          weeklyResetAt: cxWeeklyIso,
          quotaGrid: [
            { key: 'codex-5h', label: 'Codex · 5h', pct: 64, resetAt: cxShortIso, blockedByWeekly: false, note: null },
            { key: 'codex-weekly', label: 'Codex · Weekly', pct: 72, resetAt: cxWeeklyIso, blockedByWeekly: false, note: null },
          ],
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
    return obj && typeof obj.current_id === 'string' && obj.current_id.trim() ? obj.current_id.trim() : null;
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

/**
 * Read-only Cockpit Tools SQLite reader (`~/.cockpit_tools` or `options.cockpitDir` / `AGY_COCKPIT_DIR`).
 * Never touches `secure-account-storage.key` or `accounts/*.json`.
 */
function readCockpitOverview(options = {}) {
  const hasExplicitDir = Boolean(options && Object.prototype.hasOwnProperty.call(options, 'cockpitDir') && options.cockpitDir !== undefined);
  if (!hasExplicitDir && process.env.AGY_SELFTEST_DEMO_ACCOUNTS === '1') {
    return buildDemoCockpitOverview();
  }
  const cockpitDir = hasExplicitDir
    ? options.cockpitDir
    : process.env.AGY_COCKPIT_DIR !== undefined
    ? process.env.AGY_COCKPIT_DIR
    : path.join(os.homedir(), '.cockpit_tools');

  if (!cockpitDir || typeof cockpitDir !== 'string' || !fs.existsSync(cockpitDir)) {
    return {
      installed: false,
      demo: false,
      cockpitDir: cockpitDir || null,
      antigravity: { currentId: null, accounts: [] },
      codex: { currentId: null, accounts: [] },
    };
  }

  const agDbPath = path.join(cockpitDir, 'antigravity_accounts.sqlite');
  const agQuotaDbPath = path.join(cockpitDir, 'platform-quota-history-v1.sqlite');
  const cxDbPath = path.join(cockpitDir, 'codex_accounts.sqlite');
  const cxQuotaDbPath = path.join(cockpitDir, 'codex-quota-history-v1.sqlite');

  const agBase = withReadOnlySqlite(agDbPath, (db) => ({
    currentId: readIndexCurrentId(db),
    summaries: readAccountSummaries(db),
  }));

  const agObsByAccount = new Map();
  if (agBase && agBase.summaries.length > 0) {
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
      for (const s of agBase.summaries) {
        const rows = stmt.all(s.accountId);
        agObsByAccount.set(s.accountId, Array.isArray(rows) ? rows : []);
      }
    });
  }

  const agAccounts = [];
  if (agBase && agBase.summaries.length > 0) {
    for (const row of agBase.summaries) {
      const obsRows = agObsByAccount.get(row.accountId) || [];
      const latestByMetric = new Map();
      const modelQuotas = new Map();
      let maxObservedAt = null;

      for (const obs of obsRows) {
        if (!obs || !obs.metric) continue;
        const rawMetric = String(obs.metric).trim();
        const metricKey = rawMetric.toLowerCase();
        latestByMetric.set(metricKey, obs);
        if (obs.observed_at != null) {
          const tsNum = typeof obs.observed_at === 'number' ? obs.observed_at : Date.parse(String(obs.observed_at));
          if (Number.isFinite(tsNum) && (maxObservedAt === null || tsNum > maxObservedAt)) {
            maxObservedAt = tsNum;
          }
        }
        const canonicalModelId = canonicalizeCockpitModelMetric(metricKey);
        if (canonicalModelId) {
          const isExactCanonical = canonicalModelId === metricKey;
          const existing = modelQuotas.get(canonicalModelId);
          if (!existing || isExactCanonical) {
            modelQuotas.set(canonicalModelId, {
              id: canonicalModelId,
              displayName: obs.label && String(obs.label).trim() ? String(obs.label).trim() : canonicalModelId,
              pct: parsePctValue(obs.remaining),
              resetAt: toIsoTimestamp(obs.reset_at),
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
      const isCurrent = Boolean(agBase.currentId && row.accountId === agBase.currentId);

      if (!g5 && !gw) {
        agAccounts.push({
          accountId: row.accountId,
          email: row.email,
          name: row.name,
          planTier: normalizePlanTier(row.planType, 'FREE'),
          isCurrent,
          readyState: 'needs_verification',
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
        const claudeBlocked = Boolean(cwPct !== null && cwPct <= 0 && !c5Iso);
        const quotaGrid = buildAgQuotaGridCells({ g5Pct, g5Iso, gwPct, gwIso, c5Pct, c5Iso, cwPct, cwIso });

        const geminiHasQuota = Boolean((g5 || gw) && (g5Pct === null || g5Pct > 0) && (gwPct === null || gwPct > 0));
        const claudeHasQuota = Boolean(!claudeBlocked && (c5 || cw) && (c5Pct === null || c5Pct > 0) && (cwPct === null || cwPct > 0));
        const readyState = geminiHasQuota || claudeHasQuota ? 'ready' : 'exhausted';

        agAccounts.push({
          accountId: row.accountId,
          email: row.email,
          name: row.name,
          planTier,
          isCurrent,
          readyState,
          lastSwitchedAt,
          lastRefreshedAt,
          buckets: {
            g5Pct,
            g5Iso,
            gwPct,
            gwIso,
            c5Pct: claudeBlocked ? null : c5Pct,
            c5Iso,
            cwPct,
            cwIso,
            claudeBlocked,
          },
          quotaGrid,
          modelQuotas,
        });
      }
    }
  }

  const cxBase = withReadOnlySqlite(cxDbPath, (db) => ({
    currentId: readIndexCurrentId(db),
    summaries: readAccountSummaries(db),
  }));

  const cxSampleByAccount = new Map();
  if (cxBase && cxBase.summaries.length > 0) {
    withReadOnlySqlite(cxQuotaDbPath, (db) => {
      const stmt = db.prepare(
        'SELECT short_remaining, weekly_remaining, observed_at FROM quota_samples WHERE account_id = ? ORDER BY observed_at DESC LIMIT 1'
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
      const lastSwitchedAt = toIsoTimestamp(row.lastUsed || row.createdAt);
      const lastRefreshedAt = sample ? toIsoTimestamp(sample.observed_at) : null;
      const isCurrent = Boolean(cxBase.currentId && row.accountId === cxBase.currentId);
      const planTier = normalizePlanTier(row.planType, 'PLUS');
      const hasGrid = shortPct !== null || weeklyPct !== null;
      const quotaGrid = hasGrid
        ? [
            { key: 'codex-5h', label: 'Codex · 5h', pct: shortPct, resetAt: null, blockedByWeekly: false, note: null },
            { key: 'codex-weekly', label: 'Codex · Weekly', pct: weeklyPct, resetAt: null, blockedByWeekly: false, note: null },
          ]
        : null;
      const readyState =
        hasGrid && (shortPct !== null && shortPct <= 0 || weeklyPct !== null && weeklyPct <= 0) ? 'exhausted' : 'ready';

      cxAccounts.push({
        accountId: row.accountId,
        email: row.email,
        name: row.name,
        planTier,
        isCurrent,
        readyState,
        lastSwitchedAt,
        lastRefreshedAt,
        shortPct,
        shortResetAt: null,
        weeklyPct,
        weeklyResetAt: null,
        quotaGrid,
      });
    }
  }

  const installed = Boolean((agBase && agBase.summaries.length > 0) || (cxBase && cxBase.summaries.length > 0) || fs.existsSync(agDbPath) || fs.existsSync(cxDbPath));
  return {
    installed,
    demo: false,
    cockpitDir,
    antigravity: {
      currentId: (agBase && agBase.currentId) || null,
      accounts: agAccounts,
    },
    codex: {
      currentId: (cxBase && cxBase.currentId) || null,
      accounts: cxAccounts,
    },
  };
}

function buildCockpitAccountModels(cockpitAcc, baseNativeModels = []) {
  if (!cockpitAcc || cockpitAcc.readyState === 'needs_verification') return [];
  const buckets = cockpitAcc.buckets || {};
  const modelQuotas = cockpitAcc.modelQuotas instanceof Map ? cockpitAcc.modelQuotas : new Map();

  const mergedSeeds = [];
  const seenIds = new Set();
  for (const m of Array.isArray(baseNativeModels) ? baseNativeModels : []) {
    if (!m || !m.id) continue;
    const key = String(m.id).toLowerCase();
    if (seenIds.has(key)) continue;
    seenIds.add(key);
    mergedSeeds.push({ id: m.id, displayName: m.displayName || m.id, provider: m.provider || store.providerOf(m.id) });
  }
  for (const [id, obs] of modelQuotas.entries()) {
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    mergedSeeds.push({ id: obs.id || id, displayName: obs.displayName || id, provider: store.providerOf(id) });
  }
  if (!mergedSeeds.length) {
    for (const def of DEFAULT_AG_COCKPIT_MODELS) {
      const key = def.id.toLowerCase();
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      mergedSeeds.push({ id: def.id, displayName: def.displayName, provider: def.provider });
    }
  }

  return mergedSeeds.map((seed) => {
    const key = String(seed.id).toLowerCase();
    const obs = modelQuotas.get(key) || null;
    const isClaude = /claude|opus|sonnet/i.test(seed.id);
    const isGemini = /gemini/i.test(seed.id);

    let fiveHrPct = obs && obs.pct !== null ? obs.pct : null;
    let fiveHrReset = (obs && obs.resetAt) || null;
    let weeklyPct = null;
    let weeklyReset = null;

    if (isClaude) {
      if (buckets.claudeBlocked) {
        fiveHrPct = 0;
        fiveHrReset = null;
      } else {
        if (fiveHrPct === null && buckets.c5Pct != null) fiveHrPct = buckets.c5Pct;
        if (!fiveHrReset && buckets.c5Iso) fiveHrReset = buckets.c5Iso;
      }
      if (buckets.cwPct != null) weeklyPct = buckets.cwPct;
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

function finalizeCatalogNick(rawNick) {
  const models = Array.isArray(rawNick.models) ? rawNick.models : [];
  const availableModels = Array.isArray(rawNick.availableModels) ? rawNick.availableModels : [];
  const canPin = Boolean(rawNick.canPin);
  const loggedIn = Boolean(rawNick.loggedIn);

  let readyState = rawNick.readyState || null;
  if (!readyState) {
    if (!loggedIn) {
      readyState = 'offline';
    } else if (models.length > 0 && availableModels.length === 0 && canPin) {
      readyState = 'exhausted';
    } else if (canPin) {
      readyState = 'ready';
    } else {
      readyState = 'offline';
    }
  }

  const isReady = Boolean(readyState === 'ready' && canPin && loggedIn);
  const cockpitReady =
    rawNick.cockpitReady !== undefined
      ? Boolean(rawNick.cockpitReady)
      : Boolean((rawNick.source === 'cockpit' || rawNick.cockpitAccountId) && readyState === 'ready');
  const verifyUrl = readyState === 'needs_verification' ? VERIFY_GOOGLE_URL : null;
  const quotaGrid = Array.isArray(rawNick.quotaGrid) ? rawNick.quotaGrid : null;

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
    (rawNick.cockpitAccountId
      ? 'cockpit'
      : rawNick.authMode === 'byom-chatgpt' || (rawNick.authMode === 'byom-api' && rawNick.builtIn)
      ? 'byom'
      : rawNick.builtIn
      ? 'local'
      : 'saved');

  return {
    ...rawNick,
    email: rawNick.email || null,
    accountName: rawNick.accountName || null,
    source,
    cockpitAccountId: rawNick.cockpitAccountId || null,
    planTier: rawNick.planTier ? normalizePlanTier(rawNick.planTier) : null,
    isCurrent: Boolean(rawNick.isCurrent),
    readyState,
    cockpitReady,
    isReady,
    verifyUrl,
    quotaGrid,
    totalQuotaScore,
    lastSwitchedAt: rawNick.lastSwitchedAt || null,
    lastRefreshedAt: rawNick.lastRefreshedAt || rawNick.capturedAt || null,
    loggedIn,
    canPin,
    models,
    availableModels,
  };
}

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
  const hasExplicitCockpitDir = Object.prototype.hasOwnProperty.call(options, 'cockpitDir') && options.cockpitDir !== undefined;
  const isSelftestDemo = !hasExplicitCockpitDir && process.env.AGY_SELFTEST_DEMO_ACCOUNTS === '1';
  const shouldReadCockpit = isSelftestDemo || hasExplicitCockpitDir || modelsPayload === null || modelsPayload === undefined;
  const cockpit = shouldReadCockpit ? readCockpitOverview(options) : null;

  const rawSavedList = savedNicks === null ? store.loadNicks() : Array.isArray(savedNicks) ? savedNicks : [];
  const savedList = isSelftestDemo
    ? rawSavedList.filter((n) => !n || !n.email || /@example\.(?:com|org)$/i.test(String(n.email)))
    : rawSavedList;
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

  const demoProfileSignedIn = Boolean(isSelftestDemo);

  const agCockpitAccounts = cockpit && cockpit.antigravity && Array.isArray(cockpit.antigravity.accounts) ? cockpit.antigravity.accounts : [];
  const agCockpitCurrentId = cockpit && cockpit.antigravity ? cockpit.antigravity.currentId : null;

  const cxCockpitAccounts = cockpit && cockpit.codex && Array.isArray(cockpit.codex.accounts) ? cockpit.codex.accounts : [];
  const cxCockpitCurrentId = cockpit && cockpit.codex ? cockpit.codex.currentId : null;

  const [ideSigned, agentSigned, customAgDefaultSigned, byom] = await Promise.all([
    typeof options.agDefaultLoggedIn === 'boolean'
      ? Promise.resolve(options.agDefaultLoggedIn)
      : isSelftestDemo
      ? Promise.resolve(true)
      : hasExplicitCockpitDir && !options.agDefaultVscdb
      ? Promise.resolve(false)
      : appSignedIn('Antigravity IDE'),
    typeof options.agDefaultLoggedIn === 'boolean'
      ? Promise.resolve(options.agDefaultLoggedIn)
      : isSelftestDemo
      ? Promise.resolve(true)
      : hasExplicitCockpitDir && !options.agDefaultVscdb
      ? Promise.resolve(false)
      : appSignedIn('Antigravity'),
    options.agDefaultVscdb ? appSignedIn(options.agDefaultVscdb) : Promise.resolve(false),
    options.byomAccounts
      ? Promise.resolve(options.byomAccounts)
      : isSelftestDemo
      ? Promise.resolve({ ok: true, accounts: [] })
      : getByomAccounts(),
  ]);

  const agLoggedInBase =
    typeof options.agDefaultLoggedIn === 'boolean'
      ? options.agDefaultLoggedIn
      : isSelftestDemo
      ? true
      : options.agDefaultVscdb !== undefined
      ? Boolean(customAgDefaultSigned)
      : hasExplicitCockpitDir
      ? false
      : Boolean(fs.existsSync(PATHS.agyOauthToken) || ideSigned || agentSigned);

  let localAgMeta = null;
  if (options.agDefaultVscdb !== undefined) {
    localAgMeta = options.agDefaultVscdb ? readVscdbAccountMeta(options.agDefaultVscdb) : null;
  } else if (shouldReadCockpit && !isSelftestDemo && !hasExplicitCockpitDir) {
    localAgMeta = readVscdbAccountMeta('Antigravity') || readVscdbAccountMeta('Antigravity IDE');
  }

  let agCurrentCockpit = null;
  if (agCockpitAccounts.length > 0 && agLoggedInBase) {
    if (localAgMeta && localAgMeta.email) {
      const targetEmail = localAgMeta.email.trim().toLowerCase();
      agCurrentCockpit = agCockpitAccounts.find((a) => a.email && a.email.trim().toLowerCase() === targetEmail) || null;
    } else if (agCockpitCurrentId) {
      agCurrentCockpit = agCockpitAccounts.find((a) => a.accountId === agCockpitCurrentId) || null;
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
    const agDefaultModels = isNeedsVerify ? [] : buildCockpitAccountModels(agCurrentCockpit, nativeAgModels);
    const agLoggedIn = isNeedsVerify ? false : agLoggedInBase;
    const avail = agLoggedIn ? filterNickAvailableModels(agDefaultModels) : [];
    const readyState = isNeedsVerify
      ? 'needs_verification'
      : !agLoggedIn
      ? 'offline'
      : agCurrentCockpit.readyState === 'exhausted' || (agDefaultModels.length > 0 && avail.length === 0)
      ? 'exhausted'
      : 'ready';
    const canPin = agLoggedIn && readyState === 'ready';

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
      email: agCurrentCockpit.email || (localAgMeta && localAgMeta.email) || (savedAgDefault && savedAgDefault.email) || null,
      accountName: agCurrentCockpit.name || (localAgMeta && localAgMeta.name) || null,
      source: 'cockpit',
      cockpitAccountId: agCurrentCockpit.accountId,
      planTier: agCurrentCockpit.planTier || (localAgMeta && localAgMeta.planTier) || null,
      isCurrent: true,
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
    const avail = agLoggedInBase ? filterNickAvailableModels(nativeAgModels) : [];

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
      models: nativeAgModels,
      availableModels: avail,
    });
  }

  // 1b. Default Codex CLI profile (Slot #1: ~/.codex)
  const codexExe = options.codexExe !== undefined ? options.codexExe : isSelftestDemo || hasExplicitCockpitDir ? null : resolveCodexBin();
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
    const lr = await run(codexExe, ['login', 'status'], 10000);
    cxDefaultLogged = lr.ok && isCodexLoginText(`${lr.stdout}\n${lr.stderr}`);
  } else if (!hasExplicitCockpitDir) {
    cxDefaultLogged = fs.existsSync(path.join(HOME, '.codex', 'auth.json'));
  }

  let localCxEmail = null;
  if (options.codexDefaultAuthFile !== undefined) {
    localCxEmail = options.codexDefaultAuthFile ? readCodexAuthEmail(options.codexDefaultAuthFile) : null;
  } else if (shouldReadCockpit && !isSelftestDemo && !hasExplicitCockpitDir) {
    localCxEmail = readCodexAuthEmail(path.join(HOME, '.codex', 'auth.json'));
  }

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
    let cxDefaultModels = null;

    if (typeof options.checkCodexModels === 'function') {
      const customList = await options.checkCodexModels(null, { id: 'codex-default', authMode: 'codex-default' });
      if (Array.isArray(customList) && customList.length) {
        cxDefaultModels = customList.map((m) =>
          typeof m === 'string' ? makeNullQuotaModel(m, m, 'gpt') : makeNullQuotaModel(m.id, m.displayName || m.id, 'gpt')
        );
      }
    } else if (!isSelftestDemo && !hasExplicitCockpitDir && cxDefaultLogged && codexExe && (modelsPayload === null || modelsPayload === undefined)) {
      const mr = await run(codexExe, ['debug', 'models'], 8000);
      if (mr.ok) cxDefaultModels = parseCodexDebugModels(mr.stdout);
    }
    if (!cxDefaultModels || !cxDefaultModels.length) {
      cxDefaultModels = DEFAULT_CODEX_MODELS.map((m) => makeNullQuotaModel(m.id, m.displayName, 'gpt'));
    }

    if (cxCurrentCockpit && (cxCurrentCockpit.shortPct !== null || cxCurrentCockpit.weeklyPct !== null)) {
      cxDefaultModels = cxDefaultModels.map((m) =>
        normalizeCatalogModel({
          id: m.id,
          displayName: m.displayName,
          provider: m.provider || 'gpt',
          quotaRemaining: cxCurrentCockpit.shortPct !== null ? `${cxCurrentCockpit.shortPct}%` : null,
          quotaResets: cxCurrentCockpit.shortResetAt || null,
          weeklyRemaining: cxCurrentCockpit.weeklyPct !== null ? `${cxCurrentCockpit.weeklyPct}%` : null,
          weeklyResets: cxCurrentCockpit.weeklyResetAt || null,
        })
      );
    }

    const cxAvail = cxDefaultLogged ? filterNickAvailableModels(cxDefaultModels) : [];
    const cxReadyState = !cxDefaultLogged
      ? 'offline'
      : cxCurrentCockpit && cxCurrentCockpit.readyState === 'exhausted'
      ? 'exhausted'
      : cxDefaultModels.length > 0 && cxAvail.length === 0
      ? 'exhausted'
      : 'ready';
    const cxCanPin = cxDefaultLogged && cxReadyState === 'ready';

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
      email: (cxCurrentCockpit && cxCurrentCockpit.email) || localCxEmail || (savedCxDefault && savedCxDefault.email) || null,
      accountName: (cxCurrentCockpit && cxCurrentCockpit.name) || null,
      source: cxCurrentCockpit ? 'cockpit' : 'local',
      cockpitAccountId: (cxCurrentCockpit && cxCurrentCockpit.accountId) || null,
      planTier: (cxCurrentCockpit && cxCurrentCockpit.planTier) || (cxDefaultLogged ? 'PLUS' : null),
      isCurrent: Boolean(cxDefaultLogged),
      readyState: cxReadyState,
      cockpitReady: cxCurrentCockpit ? cxReadyState === 'ready' : false,
      quotaGrid: (cxCurrentCockpit && cxCurrentCockpit.quotaGrid) || null,
      lastSwitchedAt: (cxCurrentCockpit && cxCurrentCockpit.lastSwitchedAt) || null,
      lastRefreshedAt: (cxCurrentCockpit && cxCurrentCockpit.lastRefreshedAt) || capturedAt,
      loggedIn: cxDefaultLogged,
      canPin: cxCanPin,
      pinReason: cxDefaultLogged ? 'Phiên Codex CLI mặc định (~/.codex · Acc #1)' : 'Chưa đăng nhập Codex #1',
      capturedAt,
      models: cxDefaultModels,
      availableModels: cxCanPin ? cxAvail : [],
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
      accountName: acc.name || null,
      source: 'byom',
      planTier: normalizePlanTier(acc.planType, 'PLUS'),
      isCurrent: Boolean(loggedIn && acc.active),
      lastSwitchedAt: acc.updatedAt || null,
      lastRefreshedAt: acc.updatedAt || capturedAt,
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

        const localCxHomeEmail = pCheck.ok ? readCodexAuthEmail(pCheck.profileDir) : null;
        const candidateEmail = String(nick.email || localCxHomeEmail || '').trim().toLowerCase();
        const ckCxMatch = candidateEmail
          ? otherCxCockpit.find((a) => !matchedCockpitCxIds.has(a.accountId) && String(a.email || '').trim().toLowerCase() === candidateEmail)
          : null;
        if (ckCxMatch) {
          matchedCockpitCxIds.add(ckCxMatch.accountId);
          if (ckCxMatch.shortPct !== null || ckCxMatch.weeklyPct !== null) {
            codexModels = codexModels.map((m) =>
              normalizeCatalogModel({
                id: m.id,
                displayName: m.displayName,
                provider: m.provider || 'gpt',
                quotaRemaining: ckCxMatch.shortPct !== null ? `${ckCxMatch.shortPct}%` : null,
                quotaResets: ckCxMatch.shortResetAt || null,
                weeklyRemaining: ckCxMatch.weeklyPct !== null ? `${ckCxMatch.weeklyPct}%` : null,
                weeklyResets: ckCxMatch.weeklyResetAt || null,
              })
            );
          }
          if (demoProfileSignedIn && typeof options.checkCodexLogin !== 'function') {
            loggedIn = ckCxMatch.readyState !== 'needs_verification';
          }
        }

        const expectedEmail = (ckCxMatch && ckCxMatch.email) || nick.email || null;
        const cxEmailMismatch = Boolean(
          localCxHomeEmail && expectedEmail && localCxHomeEmail.trim().toLowerCase() !== expectedEmail.trim().toLowerCase()
        );
        const avail = filterNickAvailableModels(codexModels);
        const cockpitQuotaState =
          ckCxMatch && (ckCxMatch.readyState === 'exhausted' || (codexModels.length > 0 && avail.length === 0))
            ? 'exhausted'
            : 'ready';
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
            ? 'Sẵn sàng trong Cockpit — bấm ▷ đăng nhập CODEX_HOME riêng 1 lần để ghim song song'
            : 'Chưa đăng nhập CODEX_HOME này'
          : readyState === 'exhausted'
          ? 'Tài khoản Codex đã hết hạn mức khả dụng'
          : 'Cô lập qua CODEX_HOME riêng';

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
          email: expectedEmail || localCxHomeEmail || null,
          accountName: (ckCxMatch && ckCxMatch.name) || null,
          source: ckCxMatch ? 'cockpit' : 'saved',
          cockpitAccountId: (ckCxMatch && ckCxMatch.accountId) || null,
          planTier: (ckCxMatch && ckCxMatch.planTier) || (effectiveLogged ? 'PLUS' : null),
          isCurrent: false,
          readyState,
          cockpitReady,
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
        const vscdb = pCheck.ok ? path.join(pCheck.profileDir, 'User', 'globalStorage', 'state.vscdb') : null;
        const vscdbMeta = vscdb ? readVscdbAccountMeta(vscdb) : null;

        let loggedIn = false;
        if (pCheck.ok) {
          if (typeof options.checkAgProfileLogin === 'function') {
            loggedIn = Boolean(await options.checkAgProfileLogin(pCheck.profileDir, nick));
          } else if (vscdb) {
            loggedIn = await appSignedIn(vscdb);
          }
        }

        const candidateEmail = String(nick.email || (vscdbMeta && vscdbMeta.email) || '').trim().toLowerCase();
        const ckMatch = candidateEmail
          ? otherAgCockpit.find((a) => !matchedCockpitAgIds.has(a.accountId) && String(a.email || '').trim().toLowerCase() === candidateEmail)
          : null;

        if (ckMatch) {
          matchedCockpitAgIds.add(ckMatch.accountId);
          const isNeedsVerify = ckMatch.readyState === 'needs_verification';
          const ckModels = isNeedsVerify ? [] : buildCockpitAccountModels(ckMatch, nativeAgModels);
          const ckAvail = isNeedsVerify ? [] : filterNickAvailableModels(ckModels);
          const profileSignedIn =
            typeof options.checkAgProfileLogin === 'function'
              ? loggedIn
              : demoProfileSignedIn
              ? !isNeedsVerify
              : loggedIn;
          const emailMismatch = Boolean(
            vscdbMeta &&
              vscdbMeta.email &&
              ckMatch.email &&
              vscdbMeta.email.trim().toLowerCase() !== ckMatch.email.trim().toLowerCase()
          );
          const cockpitQuotaState = isNeedsVerify
            ? 'needs_verification'
            : ckMatch.readyState === 'exhausted' || (ckModels.length > 0 && ckAvail.length === 0)
            ? 'exhausted'
            : 'ready';
          const readyState = !pCheck.ok || dupProfile ? 'offline' : cockpitQuotaState;
          const cockpitReady = Boolean(readyState === 'ready');
          const ckLoggedIn = isNeedsVerify ? false : Boolean(pCheck.ok && profileSignedIn);
          const canPin = Boolean(pCheck.ok && !dupProfile && !isNeedsVerify && ckLoggedIn && !emailMismatch && readyState === 'ready');
          const pinReason = !pCheck.ok
            ? pCheck.reason
            : dupProfile
            ? 'Trùng thư mục profileDir thực tế với một nick khác'
            : isNeedsVerify
            ? 'Cần xác minh web trước khi dùng'
            : emailMismatch
            ? `Cửa sổ riêng đang đăng nhập email khác (${vscdbMeta.email})`
            : !ckLoggedIn
            ? 'Sẵn sàng trong Cockpit — bấm ▷ mở cửa sổ riêng 1 lần để ghim song song'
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
            byomAccountId: null,
            byomProviderId: null,
            gcpProject: null,
            email: ckMatch.email || nick.email || (vscdbMeta && vscdbMeta.email) || null,
            accountName: ckMatch.name || (vscdbMeta && vscdbMeta.name) || null,
            source: 'cockpit',
            cockpitAccountId: ckMatch.accountId,
            planTier: ckMatch.planTier || (vscdbMeta && vscdbMeta.planTier) || null,
            isCurrent: false,
            readyState,
            cockpitReady,
            quotaGrid: ckMatch.quotaGrid,
            lastSwitchedAt: ckMatch.lastSwitchedAt,
            lastRefreshedAt: ckMatch.lastRefreshedAt || capturedAt,
            loggedIn: ckLoggedIn,
            canPin,
            pinReason,
            capturedAt,
            models: ckModels,
            availableModels: canPin ? ckAvail : [],
          };
        }

        const savedEmailMismatch = Boolean(
          vscdbMeta &&
            vscdbMeta.email &&
            nick.email &&
            vscdbMeta.email.trim().toLowerCase() !== nick.email.trim().toLowerCase()
        );
        const canPin = Boolean(pCheck.ok && !dupProfile && loggedIn && !savedEmailMismatch);
        const basePool = nativeAgModels.length ? nativeAgModels : DEFAULT_AG_MODELS;
        const profileModels = basePool.map((m) => makeNullQuotaModel(m.id, m.displayName, m.provider));
        const pinReason = !pCheck.ok
          ? pCheck.reason
          : dupProfile
          ? 'Trùng thư mục profileDir thực tế với một nick khác'
          : savedEmailMismatch
          ? `Cửa sổ riêng đang đăng nhập email khác (${vscdbMeta.email})`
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
          email: nick.email || (vscdbMeta && vscdbMeta.email) || null,
          accountName: (vscdbMeta && vscdbMeta.name) || null,
          planTier: (vscdbMeta && vscdbMeta.planTier) || null,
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

  // 3b. Auto-discover remaining Cockpit Antigravity accounts as isolated `ag-ck-*` nicks (placed right after ag-default)
  const unclaimedAgCockpit = otherAgCockpit.filter((acc) => Boolean(acc && !matchedCockpitAgIds.has(acc.accountId)));
  const autoCkAgNicks = (
    await Promise.all(
      unclaimedAgCockpit.map(async (acc) => {
        const ckId = cockpitNickId('ag-ck', acc.accountId);
        if (seenIds.has(ckId)) return null;
        seenIds.add(ckId);

        const pCheck = inspectNickProfileDir({ id: ckId, authMode: 'ag-profile' });
        const ckProfileDir = pCheck.profileDir || path.join(store.DATA_DIR, 'nicks', ckId);
        const dupProfile = Boolean(pCheck.ok && pCheck.realKey && (realProfileOwners.get(pCheck.realKey) || new Set()).size > 0);
        const vscdb = pCheck.ok ? path.join(ckProfileDir, 'User', 'globalStorage', 'state.vscdb') : null;
        const vscdbMeta = vscdb ? readVscdbAccountMeta(vscdb) : null;

        const isNeedsVerify = acc.readyState === 'needs_verification';
        let profileSignedIn = false;
        if (pCheck.ok && !isNeedsVerify) {
          if (typeof options.checkAgProfileLogin === 'function') {
            profileSignedIn = Boolean(await options.checkAgProfileLogin(ckProfileDir, { id: ckId, email: acc.email, authMode: 'ag-profile' }));
          } else if (demoProfileSignedIn) {
            profileSignedIn = true;
          } else if (vscdb) {
            profileSignedIn = await appSignedIn(vscdb);
          }
        }

        const emailMismatch = Boolean(
          vscdbMeta &&
            vscdbMeta.email &&
            acc.email &&
            vscdbMeta.email.trim().toLowerCase() !== acc.email.trim().toLowerCase()
        );
        const accModels = isNeedsVerify ? [] : buildCockpitAccountModels(acc, nativeAgModels);
        const avail = isNeedsVerify ? [] : filterNickAvailableModels(accModels);
        const readyState = isNeedsVerify
          ? 'needs_verification'
          : !pCheck.ok || dupProfile
          ? 'offline'
          : acc.readyState === 'exhausted' || (accModels.length > 0 && avail.length === 0)
          ? 'exhausted'
          : 'ready';
        const cockpitReady = Boolean(readyState === 'ready');
        const loggedIn = isNeedsVerify ? false : Boolean(pCheck.ok && profileSignedIn);
        const canPin = Boolean(pCheck.ok && !dupProfile && !isNeedsVerify && loggedIn && !emailMismatch && readyState === 'ready');
        const pinReason = !pCheck.ok
          ? pCheck.reason
          : dupProfile
          ? 'Trùng thư mục profileDir thực tế với một nick khác'
          : isNeedsVerify
          ? 'Cần xác minh web trước khi dùng'
          : emailMismatch
          ? `Cửa sổ riêng đang đăng nhập email khác (${vscdbMeta.email})`
          : !loggedIn
          ? 'Sẵn sàng trong Cockpit — bấm ▷ mở cửa sổ riêng 1 lần để ghim song song'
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
          byomAccountId: null,
          byomProviderId: null,
          gcpProject: null,
          email: acc.email || null,
          accountName: acc.name || (vscdbMeta && vscdbMeta.name) || null,
          source: 'cockpit',
          cockpitAccountId: acc.accountId,
          planTier: acc.planTier || (vscdbMeta && vscdbMeta.planTier) || null,
          isCurrent: false,
          readyState,
          cockpitReady,
          quotaGrid: acc.quotaGrid,
          lastSwitchedAt: acc.lastSwitchedAt,
          lastRefreshedAt: acc.lastRefreshedAt || capturedAt,
          loggedIn,
          canPin,
          pinReason,
          capturedAt,
          models: accModels,
          availableModels: canPin ? avail : [],
        };
      })
    )
  ).filter(Boolean);
  if (autoCkAgNicks.length > 0) {
    catalog.splice(1, 0, ...autoCkAgNicks);
  }

  // 3c. Auto-discover remaining Cockpit Codex accounts as isolated `cx-ck-*` nicks
  const unclaimedCxCockpit = otherCxCockpit.filter((acc) => Boolean(acc && !matchedCockpitCxIds.has(acc.accountId)));
  const autoCkCxNicks = (
    await Promise.all(
      unclaimedCxCockpit.map(async (acc) => {
        const cxId = cockpitNickId('cx-ck', acc.accountId);
        if (seenIds.has(cxId)) return null;
        seenIds.add(cxId);

        const pCheck = inspectNickProfileDir({ id: cxId, authMode: 'codex-home' });
        const cxProfileDir = pCheck.profileDir || path.join(store.DATA_DIR, 'nicks', cxId);
        const dupProfile = Boolean(pCheck.ok && pCheck.realKey && (realProfileOwners.get(pCheck.realKey) || new Set()).size > 0);
        const localCxHomeEmail = pCheck.ok ? readCodexAuthEmail(cxProfileDir) : null;

        let profileSignedIn = false;
        if (pCheck.ok) {
          if (typeof options.checkCodexLogin === 'function') {
            profileSignedIn = Boolean(await options.checkCodexLogin(cxProfileDir, { id: cxId, email: acc.email, authMode: 'codex-home' }));
          } else if (demoProfileSignedIn) {
            profileSignedIn = acc.readyState !== 'needs_verification';
          } else if (codexExe && (options.codexExe !== undefined || fs.existsSync(cxProfileDir))) {
            const r = await run(codexExe, ['login', 'status'], 10000, { CODEX_HOME: cxProfileDir });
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
        const cxModels = DEFAULT_CODEX_MODELS.map((m) =>
          normalizeCatalogModel({
            id: m.id,
            displayName: m.displayName,
            provider: 'gpt',
            quotaRemaining: acc.shortPct !== null ? `${acc.shortPct}%` : null,
            quotaResets: acc.shortResetAt || null,
            weeklyRemaining: acc.weeklyPct !== null ? `${acc.weeklyPct}%` : null,
            weeklyResets: acc.weeklyResetAt || null,
          })
        );
        const avail = filterNickAvailableModels(cxModels);
        const readyState = !pCheck.ok || dupProfile
          ? 'offline'
          : acc.readyState === 'exhausted' || (cxModels.length > 0 && avail.length === 0)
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
          ? 'Sẵn sàng trong Cockpit — bấm ▷ đăng nhập CODEX_HOME riêng 1 lần để ghim song song'
          : readyState === 'exhausted'
          ? 'Tài khoản Codex đã hết hạn mức khả dụng'
          : 'Cô lập qua CODEX_HOME riêng';

        return {
          id: cxId,
          label: acc.email || cxId,
          provider: 'codex',
          authMode: 'codex-home',
          builtIn: true,
          profileDir: cxProfileDir,
          byomAccountId: null,
          byomProviderId: null,
          gcpProject: null,
          email: acc.email || null,
          accountName: acc.name || null,
          source: 'cockpit',
          cockpitAccountId: acc.accountId,
          planTier: acc.planTier,
          isCurrent: false,
          readyState,
          cockpitReady,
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
      planTier: 'API',
      loggedIn: true,
      canPin: true,
      pinReason: 'Ghim qua route model riêng sẵn có trên agy-byom',
      capturedAt,
      models: group.models,
      availableModels: filterNickAvailableModels(group.models),
    });
  }

  return catalog.map((n) => {
    if (!n.planTier) {
      if (n.authMode === 'byom-api' || n.authMode === 'ag-adc') n.planTier = 'API';
      else if (n.authMode === 'byom-chatgpt' && n.loggedIn) n.planTier = 'PLUS';
    }
    return finalizeCatalogNick(n);
  });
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
  cockpitNickId,
  readCodexAuthEmail,
  readVscdbAccountMeta,
  readCockpitOverview,
  buildAgQuotaGridFromModels,
  resolveNickCatalog,
  getAllStatus,
  buildSurfaces,
  resolveGh,
  readGitCredentialGithub,
};
