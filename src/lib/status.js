'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

const store = require('./store');
const { redactSecrets } = require('../core/redact');
const {
  verifySafeNickPath,
  normalizePlanTier,
  canonicalizeCockpitModelMetric,
} = require('../core/schema');
const codexManager = require('../providers/codex-manager');
const quotaAggregator = require('../providers/quota-aggregator');

const HOME = os.homedir();
const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const STATUS_CACHE_TTL_MS = 20000;

let cachedStatusPayload = null;
let cachedStatusAt = 0;
let statusCacheGen = 0;
let inflightStatusPromise = null;
let inflightStatusGen = 0;

function invalidateStatusCache() {
  statusCacheGen += 1;
  cachedStatusPayload = null;
  cachedStatusAt = 0;
  inflightStatusPromise = null;
  inflightStatusGen = 0;
}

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

function isExistingFile(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveAgIdeExe(localAppData, programFiles) {
  let lad = localAppData;
  let pf = programFiles;
  if (localAppData && typeof localAppData === 'object') {
    lad = localAppData.localAppData;
    pf = localAppData.programFiles;
  }
  const hasExplicitLad = lad !== undefined;
  const resolvedLad = hasExplicitLad ? String(lad || '') : process.env.LOCALAPPDATA || LOCALAPPDATA;
  const resolvedPf =
    pf !== undefined
      ? String(pf || '')
      : hasExplicitLad
      ? ''
      : process.env.ProgramFiles || 'C:\\Program Files';

  const candidates = [];
  if (resolvedLad) {
    candidates.push(
      path.join(resolvedLad, 'Programs', 'Antigravity IDE', 'Antigravity IDE.exe'),
      path.join(resolvedLad, 'Programs', 'Antigravity IDE', 'Antigravity.exe')
    );
  }
  if (resolvedPf) {
    candidates.push(
      path.join(resolvedPf, 'Antigravity IDE', 'Antigravity IDE.exe'),
      path.join(resolvedPf, 'Antigravity IDE', 'Antigravity.exe')
    );
  }
  if (resolvedLad) {
    candidates.push(
      path.join(resolvedLad, 'Programs', 'Antigravity IDE', 'bin', 'antigravity-ide.cmd'),
      path.join(resolvedLad, 'Programs', 'Antigravity IDE', 'bin', 'antigravity.cmd')
    );
  }
  if (resolvedPf) {
    candidates.push(
      path.join(resolvedPf, 'Antigravity IDE', 'bin', 'antigravity-ide.cmd'),
      path.join(resolvedPf, 'Antigravity IDE', 'bin', 'antigravity.cmd')
    );
  }

  for (const candidate of candidates) {
    if (isExistingFile(candidate)) return candidate;
  }
  return null;
}

function resolveAgAgentExe(localAppData, programFiles) {
  let lad = localAppData;
  let pf = programFiles;
  if (localAppData && typeof localAppData === 'object') {
    lad = localAppData.localAppData;
    pf = localAppData.programFiles;
  }
  const hasExplicitLad = lad !== undefined;
  const resolvedLad = hasExplicitLad ? String(lad || '') : process.env.LOCALAPPDATA || LOCALAPPDATA;
  const resolvedPf =
    pf !== undefined
      ? String(pf || '')
      : hasExplicitLad
      ? ''
      : process.env.ProgramFiles || 'C:\\Program Files';

  const candidates = [];
  if (resolvedLad) {
    candidates.push(
      path.join(resolvedLad, 'Programs', 'antigravity', 'Antigravity.exe'),
      path.join(resolvedLad, 'Programs', 'Antigravity', 'Antigravity.exe'),
      path.join(resolvedLad, 'Antigravity', 'Antigravity.exe')
    );
  }
  if (resolvedPf) {
    candidates.push(path.join(resolvedPf, 'Antigravity', 'Antigravity.exe'));
  }

  for (const candidate of candidates) {
    if (isExistingFile(candidate)) return candidate;
  }
  return null;
}

function resolveAgCliExe(localAppData, pathEnv) {
  let lad = localAppData;
  let customPathEnv = pathEnv;
  if (localAppData && typeof localAppData === 'object') {
    lad = localAppData.localAppData;
    customPathEnv = localAppData.pathEnv;
  }
  const hasExplicitLad = lad !== undefined;
  const resolvedLad = hasExplicitLad ? String(lad || '') : process.env.LOCALAPPDATA || LOCALAPPDATA;

  if (resolvedLad) {
    const directCandidates = [
      path.join(resolvedLad, 'agy', 'bin', 'agy.exe'),
      path.join(resolvedLad, 'Programs', 'antigravity', 'bin', 'agy.exe'),
      path.join(resolvedLad, 'Programs', 'Antigravity', 'bin', 'agy.exe'),
      path.join(resolvedLad, 'Programs', 'Antigravity IDE', 'bin', 'agy.exe'),
    ];
    for (const candidate of directCandidates) {
      if (isExistingFile(candidate)) return candidate;
    }
  }

  const rawPath = customPathEnv !== undefined ? String(customPathEnv || '') : String(process.env.PATH || '');
  const defaultRealLadNorm = path.resolve(LOCALAPPDATA).toLowerCase();
  const skipHostLadInPath =
    hasExplicitLad &&
    customPathEnv === undefined &&
    (!resolvedLad || path.resolve(resolvedLad).toLowerCase() !== defaultRealLadNorm);

  for (const dir of rawPath.split(path.delimiter).filter(Boolean)) {
    const trimmed = dir.trim().replace(/^"+|"+$/g, '');
    if (!trimmed) continue;
    if (skipHostLadInPath) {
      const normDir = path.resolve(trimmed).toLowerCase();
      if (normDir === defaultRealLadNorm || normDir.startsWith(`${defaultRealLadNorm}${path.sep}`)) {
        continue;
      }
    }
    const candidate = path.join(trimmed, 'agy.exe');
    if (isExistingFile(candidate)) return candidate;
  }
  return null;
}

const PATHS = {
  agy: resolveAgCliExe() || path.join(LOCALAPPDATA, 'agy', 'bin', 'agy.exe'),
  agIde: resolveAgIdeExe(),
  agAgent: resolveAgAgentExe(),
  agCli: resolveAgCliExe(),
  agyCliSettings: path.join(HOME, '.gemini', 'antigravity-cli', 'settings.json'),
  agyOauthToken: path.join(HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
  nick2Root: findSecondaryUserRoot(),
  mcpConfig: path.join(HOME, '.gemini', 'config', 'mcp_config.json'),
  mcpSchemaDir: path.join(HOME, '.gemini', 'antigravity', 'mcp', 'codex'),
  codexBinRoot: path.join(LOCALAPPDATA, 'OpenAI', 'Codex', 'bin'),
};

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
  const exe = resolveAgCliExe() || resolveExe(PATHS.agy, 'agy');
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
  const exe = resolveAgCliExe() || resolveExe(PATHS.agy, 'agy');
  const r = await run(exe, ['-p', '/usage', '--output-format', 'json'], timeoutMs, extraEnv);
  const json = tryParseJson(r.stdout);
  if (!json) return { ok: false, error: redactSecrets(r.error || r.stderr.trim() || 'Không lấy được quota') };
  return parseAgyUsage(json);
}

function pickQuotaBuckets(quota, re) {
  const g = quota && quota.ok && Array.isArray(quota.groups) ? quota.groups.find((x) => re.test(x.name)) : null;
  if (!g) return null;
  const b5 = g.buckets.find((b) => b.window === '5h') || null;
  const bw = g.buckets.find((b) => b.window === 'weekly') || null;
  return { b5, bw };
}

async function refreshModelsLive(modelsFilePath) {
  const exe = resolveAgCliExe() || resolveExe(PATHS.agy, 'agy');
  const customEndpoint = process.env.CLOUD_CODE_URL ? String(process.env.CLOUD_CODE_URL).trim() : '';
  const extraEnv = customEndpoint ? { CLOUD_CODE_URL: customEndpoint, GOOGLE_GEMINI_BASE_URL: customEndpoint } : null;
  const [modelsRes, quota] = await Promise.all([run(exe, ['models'], 20000, extraEnv), getAgyQuota()]);
  if (!modelsRes.ok) {
    throw new Error(redactSecrets(modelsRes.error || modelsRes.stderr.trim() || 'agy models thất bại'));
  }
  const gem = pickQuotaBuckets(quota, /gemini/i);
  const third = pickQuotaBuckets(quota, /claude|gpt/i);
  const rawModels = [];
  for (const line of modelsRes.stdout.split(/\r?\n/)) {
    const parts = line.split('\t');
    if (parts.length < 2) continue;
    const id = parts[0].trim();
    if (!id || id.startsWith('Fetching')) continue;
    const q = /claude|opus|sonnet/i.test(id) ? third : /gemini|orchestrator/i.test(id) ? gem : null;
    rawModels.push({
      id,
      displayName: parts[1].trim(),
      quotaRemaining: q && q.b5 ? q.b5.pct : null,
      quotaResets: q && q.b5 ? q.b5.resetTime : null,
      weeklyRemaining: q && q.bw ? q.bw.pct : null,
      weeklyResets: q && q.bw ? q.bw.resetTime : null,
    });
  }
  const models = store.sanitizeModelsList(rawModels);
  const payload = { capturedAt: new Date().toISOString(), source: 'agy models + agy -p /usage', models, quota };
  if (modelsFilePath) {
    store.writeJson(modelsFilePath, payload);
  }
  return payload;
}

function parseByomAccounts(json) {
  if (!json || typeof json !== 'object') return { ok: false, error: 'Không đọc được dữ liệu tài khoản' };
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
  return { ok: true, accounts: [], pool: null };
}

async function getByomGateway() {
  return {
    ok: false,
    inSync: false,
    endpointBase: null,
    gateway: null,
    ideInSync: false,
    agentHook: false,
    cliInSync: false,
    syncedCount: 0,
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
      child = spawn('git', ['credential', 'fill'], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
      });
    } catch {
      return done(null);
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      done(null);
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += String(d)));
    child.on('error', () => {
      clearTimeout(timer);
      done(null);
    });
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

function buildSurfaces(opts = {}) {
  const {
    agy,
    byomAccounts,
    byomGateway,
    codex,
    gh,
    ideSignedIn,
    agentSignedIn,
    ideExe: optIdeExe,
    agentExe: optAgentExe,
    cliExe: optCliExe,
    ideInstalled: optIdeInstalled,
    agentInstalled: optAgentInstalled,
    cliInstalled: optCliInstalled,
  } = opts;
  const legacyByomConnected = Boolean(byomAccounts && byomAccounts.ok && Array.isArray(byomAccounts.accounts) && byomAccounts.accounts.some((a) => a.status === 'connected'));
  const codexLogged = Boolean(codex && codex.loggedIn);
  const ide = ideSignedIn !== undefined ? Boolean(ideSignedIn) : fs.existsSync(vscdbPath('Antigravity IDE'));
  const agent = agentSignedIn !== undefined ? Boolean(agentSignedIn) : fs.existsSync(vscdbPath('Antigravity'));
  const cli = Boolean(agy && agy.nick1Logged);
  const ideExe = optIdeExe !== undefined ? optIdeExe : resolveAgIdeExe();
  const agentExe = optAgentExe !== undefined ? optAgentExe : resolveAgAgentExe();
  const cliExe = optCliExe !== undefined ? optCliExe : resolveAgCliExe();
  const ideInstalled = optIdeInstalled !== undefined ? Boolean(optIdeInstalled) : Boolean(ideExe);
  const agentInstalled = optAgentInstalled !== undefined ? Boolean(optAgentInstalled) : Boolean(agentExe);
  const cliInstalled = optCliInstalled !== undefined ? Boolean(optCliInstalled) : Boolean((agy && agy.ok) || cliExe);
  const cliVersion = (agy && agy.version) || null;
  const g = byomGateway || {};
  const codexIde = codexLogged && codexIdeExtension();
  const codexAgent = codexLogged && codexDesktopInstalled();
  return {
    antigravity: {
      ide,
      agent,
      cli,
      ideInstalled,
      agentInstalled,
      cliInstalled,
      cliVersion,
    },
    claude: {
      ide,
      agent,
      cli,
      ideInstalled,
      agentInstalled,
      cliInstalled,
      cliVersion,
    },
    gpt: { ide: codexIde, agent: codexAgent, cli: codexLogged, connected: codexLogged, ideInstalled: codexIdeExtension(), agentInstalled: codexDesktopInstalled() },
    chatgpt: {
      ide: legacyByomConnected ? Boolean(g.ideInSync) : codexIde,
      agent: legacyByomConnected ? Boolean(g.agentHook) : codexAgent,
      cli: legacyByomConnected ? Boolean(g.cliInSync) : codexLogged,
      connected: legacyByomConnected || codexLogged,
    },
    codex: { ide: codexIde, agent: codexAgent, cli: codexLogged, ideInstalled: codexIdeExtension(), agentInstalled: codexDesktopInstalled() },
    github: { ide: Boolean(gh && gh.gitCredential), agent: Boolean(gh && gh.loggedIn), cli: Boolean(gh && gh.loggedIn) },
  };
}

function readCodexAuthMeta(authFileOrDir) {
  return codexManager.readCodexAuthMeta(authFileOrDir);
}

function readCodexAuthEmail(authFileOrDir) {
  return codexManager.readCodexAuthMeta(authFileOrDir).email;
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
        // ignore
      }
    }
  }
}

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

function resolveNickCatalog(savedNicks = [], modelsPayload = null, options = {}) {
  return quotaAggregator.resolveNickCatalog(savedNicks, modelsPayload, {
    dataDir: store.DATA_DIR,
    loadNicks: store.loadNicks,
    loadModels: store.loadModels,
    appSignedIn,
    readVscdbAccountMeta,
    resolveCodexBin,
    agyOauthTokenPath: PATHS.agyOauthToken,
    nick2Root: PATHS.nick2Root,
    agyExe: resolveExe(PATHS.agy, 'agy'),
    run,
    ...options,
  });
}

async function computeAllStatus() {
  const ideExe = resolveAgIdeExe();
  const agentExe = resolveAgAgentExe();
  const cliExe = resolveAgCliExe();
  const [agy, agyQuota, codex, gh, ideSignedIn, agentSignedIn] = await Promise.all([
    getAgyVersion(),
    getAgyQuota(),
    getCodexStatus(),
    getGhStatus(),
    appSignedIn('Antigravity IDE'),
    appSignedIn('Antigravity'),
  ]);
  const byomAccounts = { ok: true, accounts: [], pool: null };
  const byomGateway = await getByomGateway();
  const surfaces = buildSurfaces({
    agy,
    byomAccounts,
    byomGateway,
    codex,
    gh,
    ideSignedIn,
    agentSignedIn,
    ideExe,
    agentExe,
    cliExe,
  });
  return { checkedAt: new Date().toISOString(), agy, agyQuota, byomAccounts, byomGateway, codex, gh, surfaces, codexMcp: getCodexMcpStatus() };
}

function getAllStatus(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const isNodeTest = process.execArgv.includes('--test') || process.env.NODE_ENV === 'test';
  const allowCache = !opts.force && (!isNodeTest || opts.useCache === true);
  if (allowCache && cachedStatusPayload && Date.now() - cachedStatusAt < STATUS_CACHE_TTL_MS) {
    return Promise.resolve(cachedStatusPayload);
  }
  if (inflightStatusPromise && inflightStatusGen === statusCacheGen) {
    if (!opts.force) {
      return inflightStatusPromise;
    }
  }
  if (opts.force) {
    // Advance cache generation & clear stale cache so normal callers join this forced probe cleanly.
    statusCacheGen += 1;
    cachedStatusPayload = null;
    cachedStatusAt = 0;
  }
  const probeGen = statusCacheGen;
  const runPromise = computeAllStatus()
    .then((res) => {
      if (probeGen === statusCacheGen && (allowCache || opts.force)) {
        cachedStatusPayload = res;
        cachedStatusAt = Date.now();
      }
      return res;
    })
    .finally(() => {
      if (inflightStatusPromise === runPromise) {
        inflightStatusPromise = null;
        inflightStatusGen = 0;
      }
    });
  inflightStatusPromise = runPromise;
  inflightStatusGen = probeGen;
  return runPromise;
}

module.exports = {
  PATHS,
  resolveAgIdeExe,
  resolveAgAgentExe,
  resolveAgCliExe,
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
  cockpitNickId: quotaAggregator.cockpitNickId,
  normalizePlanTier,
  canonicalizeCockpitModelMetric,
  computeReadyQuotaPct: quotaAggregator.computeReadyQuotaPct,
  readCodexAuthMeta,
  readCodexAuthEmail,
  readVscdbAccountMeta,
  readCockpitOverview: quotaAggregator.readCockpitOverview,
  buildCockpitAccountModels: quotaAggregator.buildCockpitAccountModels,
  buildGptCodexModelsForPlan: quotaAggregator.buildGptCodexModelsForPlan,
  buildAgQuotaGridFromModels: quotaAggregator.buildAgQuotaGridFromModels,
  collapseLocalQuotaVariants: quotaAggregator.collapseLocalQuotaVariants,
  mergeLiveLsQuotas: quotaAggregator.mergeLiveLsQuotas,
  resolveNickCatalog,
  getAllStatus,
  invalidateStatusCache,
  buildSurfaces,
  resolveGh,
  readGitCredentialGithub,
};
