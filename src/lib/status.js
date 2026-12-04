'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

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

function run(file, args, timeoutMs = 15000, extraEnv = null) {
  return new Promise((resolve) => {
    const env = extraEnv ? { ...process.env, ...extraEnv } : process.env;
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err && typeof err.code === 'number' ? err.code : err ? -1 : 0,
        error: err ? err.message : null,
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
  if (!r.ok) return { ok: false, error: r.error || r.stderr.trim(), nick1Logged, nick2UserExists, nick2Logged };
  return {
    ok: true,
    path: exe,
    version: (r.stdout || r.stderr).trim().split(/\r?\n/)[0],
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

async function getAgyQuota() {
  const exe = resolveExe(PATHS.agy, 'agy');
  const r = await run(exe, ['-p', '/usage', '--output-format', 'json'], 20000);
  const json = tryParseJson(r.stdout);
  if (!json) return { ok: false, error: r.error || r.stderr.trim() || 'Không lấy được quota' };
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
  if (!modelsRes.ok) throw new Error(modelsRes.error || modelsRes.stderr.trim() || 'agy models thất bại');
  const pick = (re) => {
    const g = quota.ok ? quota.groups.find((x) => re.test(x.name)) : null;
    if (!g) return null;
    const b5 = g.buckets.find((b) => b.window === '5h') || null;
    const bw = g.buckets.find((b) => b.window === 'weekly') || null;
    return { b5, bw };
  };
  const gem = pick(/gemini/i);
  const third = pick(/claude|gpt/i);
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
    fs.mkdirSync(path.dirname(modelsFilePath), { recursive: true });
    fs.writeFileSync(modelsFilePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  }
  return payload;
}

async function refreshModelsDirect(modelsFilePath) {
  const exe = resolveExe(PATHS.agy, 'agy');
  const [modelsRes, quota] = await Promise.all([run(exe, ['models'], 20000), getAgyQuota()]);
  if (!modelsRes.ok) throw new Error(modelsRes.error || modelsRes.stderr.trim() || 'agy models thất bại');

  let geminiQuota = null;
  let geminiReset = null;
  let claudeQuota = null;
  let claudeReset = null;
  if (quota.ok) {
    for (const g of quota.groups) {
      const b5h = g.buckets.find((b) => b.window === '5h') || g.buckets[0];
      if (!b5h) continue;
      if (/gemini/i.test(g.name)) {
        geminiQuota = b5h.pct;
        geminiReset = b5h.resetTime;
      } else if (/claude/i.test(g.name)) {
        claudeQuota = b5h.pct;
        claudeReset = b5h.resetTime;
      }
    }
  }

  const byId = new Map();
  if (modelsFilePath && fs.existsSync(modelsFilePath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(modelsFilePath, 'utf8'));
      for (const m of existing.models || []) {
        if (m && m.id && String(m.id).startsWith('byom/')) byId.set(m.id, m);
      }
    } catch {
      // ignore
    }
  }

  if (fs.existsSync(PATHS.agyCliSettings)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(PATHS.agyCliSettings, 'utf8'));
      const custom = (cfg.customModelsConfig && cfg.customModelsConfig.customModels) || [];
      const efforts = [
        ['low', 'Low'],
        ['medium', 'Medium'],
        ['high', 'High'],
        ['xhigh', 'Extra'],
      ];
      for (const cm of custom) {
        const slug = String(cm.modelName || '').split('/').pop();
        if (!slug) continue;
        for (const [eff, effLabel] of efforts) {
          const id = `byom/${slug}-${eff}`;
          if (!byId.has(id)) {
            byId.set(id, { id, displayName: `${cm.label || slug} (${effLabel})`, quotaRemaining: '100%', quotaResets: null });
          }
        }
      }
    } catch {
      // ignore
    }
  }

  for (const line of modelsRes.stdout.split(/\r?\n/)) {
    const parts = line.split('\t');
    if (parts.length < 2) continue;
    const id = parts[0].trim();
    const displayName = parts[1].trim();
    if (!id || id.startsWith('Fetching')) continue;
    const isClaude = /claude|opus|sonnet/i.test(id);
    byId.set(id, {
      id,
      displayName,
      quotaRemaining: isClaude ? claudeQuota : geminiQuota,
      quotaResets: isClaude ? claudeReset : geminiReset,
    });
  }

  const models = Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
  const payload = { capturedAt: new Date().toISOString(), source: 'agy models + /usage + agy-byom', models, quota };
  if (modelsFilePath) {
    fs.mkdirSync(path.dirname(modelsFilePath), { recursive: true });
    fs.writeFileSync(modelsFilePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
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
  if (!json) return { ok: false, error: r.error || r.stderr.trim() || 'agy-byom không trả JSON' };
  return parseByomAccounts(json);
}

async function getByomGateway() {
  const exe = resolveExe(PATHS.agyByom, 'agy-byom');
  const r = await run(exe, ['status']);
  const json = tryParseJson(r.stdout);
  if (!json) {
    return { ok: false, error: r.error || 'agy-byom status không trả JSON', raw: (r.stdout || r.stderr).slice(0, 800) };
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

async function getCodexStatus() {
  const exe = resolveCodexBin();
  if (!exe) return { ok: false, error: 'Không tìm thấy codex.exe' };
  const v = await run(exe, ['--version']);
  const l = await run(exe, ['login', 'status']);
  const login = [l.stdout, l.stderr].map((s) => s.trim()).filter(Boolean).join(' | ');
  return {
    ok: v.ok && l.ok,
    path: exe,
    version: (v.stdout || v.stderr).trim(),
    login,
    loggedIn: /logged in/i.test(login),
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
    result.error = `mcp_config.json lỗi: ${e.message}`;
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
        result.logTail = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/).slice(-20);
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
    account: m ? m[1] : gitCred && gitCred.username ? gitCred.username : null,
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

/** Presence of the sign-in key in an Electron app's state DB (the value itself is never read). */
function appSignedIn(appDirName) {
  try {
    const file = path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), appDirName, 'User', 'globalStorage', 'state.vscdb');
    return fs.readFileSync(file).includes(Buffer.from('antigravityUnifiedStateSync.oauthToken'));
  } catch {
    return false;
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
function buildSurfaces({ agy, byomAccounts, byomGateway, codex, gh }) {
  const gptConnected = Boolean(byomAccounts && byomAccounts.ok && byomAccounts.accounts.some((a) => a.status === 'connected'));
  const ide = appSignedIn('Antigravity IDE');
  const agent = appSignedIn('Antigravity');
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

async function getAllStatus() {
  const [agy, agyQuota, byomAccounts, byomGateway, codex, gh] = await Promise.all([
    getAgyVersion(),
    getAgyQuota(),
    getByomAccounts(),
    getByomGateway(),
    getCodexStatus(),
    getGhStatus(),
  ]);
  const surfaces = buildSurfaces({ agy, byomAccounts, byomGateway, codex, gh });
  return { checkedAt: new Date().toISOString(), agy, agyQuota, byomAccounts, byomGateway, codex, gh, surfaces, codexMcp: getCodexMcpStatus() };
}

module.exports = {
  PATHS,
  tryParseJson,
  parseByomAccounts,
  parseAgyUsage,
  resolveCodexBin,
  getAgyVersion,
  getAgyQuota,
  refreshModelsDirect,
  refreshModelsLive,
  getByomAccounts,
  getByomGateway,
  getCodexStatus,
  getCodexMcpStatus,
  getAllStatus,
  buildSurfaces,
  resolveGh,
  readGitCredentialGithub,
};
