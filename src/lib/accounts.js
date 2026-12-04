'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const status = require('./status');
const office = require('./office');

const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const ANTIGRAVITY_CMD = path.join(LOCALAPPDATA, 'Programs', 'Antigravity IDE', 'bin', 'antigravity.cmd');

const PRESETS = ['anthropic', 'openai', 'openrouter', 'deepseek', 'groq', 'together', 'fireworks', 'gemini', 'qwen', 'zai', 'kimi'];

const TITLE_RE = /^[A-Za-z0-9 _.-]{1,64}$/;
const EXE_UNSAFE_RE = /["&|<>^%\r\n!\x00]/;
const ARG_SAFE_RE = /^[A-Za-z0-9._:/\\=-]{1,260}$/;
const ACCOUNT_ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const ALIAS_RE = /^[a-z0-9][a-z0-9._-]{0,60}$/;
const NICK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** Open a visible console window running an interactive login (browser OAuth). */
function openConsole(title, exe, args = [], extraEnv = null) {
  if (typeof title !== 'string' || !title.trim() || !TITLE_RE.test(title)) {
    throw new Error('Tiêu đề cửa sổ không hợp lệ');
  }
  if (!exe || typeof exe !== 'string' || !exe.trim() || EXE_UNSAFE_RE.test(exe)) {
    throw new Error('Đường dẫn thực thi không hợp lệ');
  }
  if (path.isAbsolute(exe)) {
    if (!fs.existsSync(exe)) throw new Error(`Không tìm thấy ${exe}`);
  } else if (/\s/.test(exe)) {
    throw new Error('Đường dẫn thực thi không hợp lệ');
  }
  if (!Array.isArray(args)) {
    throw new Error('Danh sách tham số không hợp lệ');
  }
  for (const a of args) {
    if (typeof a !== 'string' || !ARG_SAFE_RE.test(a) || /\s/.test(a) || EXE_UNSAFE_RE.test(a)) {
      throw new Error(`Tham số không hợp lệ: ${a}`);
    }
  }
  if (extraEnv !== null && typeof extraEnv !== 'object') {
    throw new Error('Biến môi trường không hợp lệ');
  }
  const argPart = args.length ? ` ${args.join(' ')}` : '';
  const cmdline = `/c start "${title}" cmd.exe /k ""${exe}"${argPart}"`;
  const child = spawn('cmd.exe', [cmdline], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    windowsVerbatimArguments: true,
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
  });
  child.on('error', () => {});
  child.unref();
  return { ok: true };
}

function loginChatGPT() {
  const exe = fs.existsSync(status.PATHS.agyByom) ? status.PATHS.agyByom : 'agy-byom';
  return openConsole('Dang nhap ChatGPT', exe, ['chatgpt', 'login', '--add', '--sync']);
}

function loginCodex() {
  const exe = status.resolveCodexBin();
  if (!exe) throw new Error('Không tìm thấy codex.exe');
  return openConsole('Dang nhap Codex', exe, ['login']);
}

function loginGitHub() {
  return openConsole('Dang nhap GitHub CLI', status.resolveGh(), ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web', '-c']);
}

function loginGitCredential() {
  return openConsole('Dang nhap Git IDE', 'git', ['credential-manager', 'github', 'login']);
}

function openApp(exePath) {
  if (!fs.existsSync(exePath)) throw new Error(`Không tìm thấy ${exePath}`);
  const child = spawn(exePath, [], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  return { ok: true };
}

function syncAntigravity() {
  const exe = fs.existsSync(status.PATHS.agyByom) ? status.PATHS.agyByom : 'agy-byom';
  return new Promise((resolve) => {
    execFile(exe, ['sync-antigravity'], { timeout: 60000, windowsHide: true }, (err, stdout, stderr) => {
      const raw = String(stdout || stderr || (err && err.message) || '');
      resolve({ ok: !err, output: office.redactSecrets(raw).slice(0, 600) });
    });
  });
}

const AG_APP = path.join(LOCALAPPDATA, 'Programs', 'antigravity', 'Antigravity.exe');
const AG_IDE_EXE = path.join(LOCALAPPDATA, 'Programs', 'Antigravity IDE', 'Antigravity.exe');
const AG_ALT_EXE = path.join(LOCALAPPDATA, 'Antigravity', 'Antigravity.exe');
const AG_PF_EXE = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Antigravity', 'Antigravity.exe');
const AG_BYOM_CMD = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'agy-byom', 'launch-antigravity.cmd');

const COCKPIT_TOOLS_URL = 'https://github.com/jlcodes99/cockpit-tools';
const VERIFY_GOOGLE_URL = 'https://accounts.google.com/AccountChooser';

function openExternalSafe(url) {
  try {
    const electron = require('electron');
    if (electron && electron.shell && typeof electron.shell.openExternal === 'function') {
      return Promise.resolve(electron.shell.openExternal(url));
    }
  } catch {
    // Fallback no-op when invoked outside Electron runtime (e.g. unit tests)
  }
  return Promise.resolve();
}

function resolveCockpitToolsExe() {
  const localAppData = process.env.LOCALAPPDATA || LOCALAPPDATA;
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const candidates = [
    path.join(localAppData, 'Cockpit Tools', 'Cockpit Tools.exe'),
    path.join(localAppData, 'Programs', 'Cockpit Tools', 'Cockpit Tools.exe'),
    path.join(localAppData, 'Programs', 'cockpit-tools', 'Cockpit Tools.exe'),
    path.join(programFiles, 'Cockpit Tools', 'Cockpit Tools.exe'),
  ];
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore inaccessible candidate
    }
  }
  return null;
}

async function openCockpitTools() {
  const exe = resolveCockpitToolsExe();
  if (exe) {
    openApp(exe);
    return { ok: true, installed: true, hint: 'Đã mở Cockpit Tools.' };
  }
  await openExternalSafe(COCKPIT_TOOLS_URL);
  return {
    ok: true,
    installed: false,
    hint: 'Chưa thấy file chạy Cockpit Tools, đã mở trang dự án trên trình duyệt.',
  };
}

async function verifyNickWeb(nick) {
  if (nick !== undefined && nick !== null && typeof nick !== 'object') {
    throw new Error('Hồ sơ nick không hợp lệ');
  }
  let isolatedOpened = false;
  if (nick && nick.authMode === 'ag-profile' && (resolveAntigravityExe() || fs.existsSync(ANTIGRAVITY_CMD))) {
    openIsolatedAntigravity(nick);
    isolatedOpened = true;
  }
  await openExternalSafe(VERIFY_GOOGLE_URL);
  return {
    ok: true,
    isolatedOpened,
    url: VERIFY_GOOGLE_URL,
    hint: 'Đã mở xác minh tài khoản Google trên trình duyệt & cửa sổ độc lập.',
  };
}

function resolveAntigravityExe() {
  for (const candidate of [AG_APP, AG_ALT_EXE, AG_IDE_EXE, AG_PF_EXE]) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveGcloudExe() {
  const candidates = [
    path.join(LOCALAPPDATA, 'Google', 'Cloud SDK', 'google-cloud-sdk', 'bin', 'gcloud.cmd'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Cloud SDK', 'google-cloud-sdk', 'bin', 'gcloud.cmd'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Cloud SDK', 'google-cloud-sdk', 'bin', 'gcloud.cmd'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of pathDirs) {
    for (const name of ['gcloud.cmd', 'gcloud.exe', 'gcloud']) {
      const full = path.join(d, name);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

function openAgentApp() {
  if (fs.existsSync(AG_BYOM_CMD)) {
    const child = spawn('cmd.exe', ['/c', AG_BYOM_CMD], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
    return { ok: true };
  }
  const exe = resolveAntigravityExe();
  if (exe) return openApp(exe);
  if (fs.existsSync(ANTIGRAVITY_CMD)) return openAntigravity();
  throw new Error('Không tìm thấy Antigravity trên máy');
}

function openIsolatedAntigravity(nick) {
  const profileDir = resolveProfileDir(nick);
  fs.mkdirSync(path.join(profileDir, 'User'), { recursive: true });
  const exe = resolveAntigravityExe();
  const childEnv = { ...process.env };
  if (fs.existsSync(AG_BYOM_CMD) || fs.existsSync(status.PATHS.agyByom)) {
    if (!childEnv.CLOUD_CODE_URL) childEnv.CLOUD_CODE_URL = 'http://127.0.0.1:24180';
    if (!childEnv.GOOGLE_GEMINI_BASE_URL) childEnv.GOOGLE_GEMINI_BASE_URL = 'http://127.0.0.1:24180';
    if (!childEnv.AICODE_ENDPOINT_URL) childEnv.AICODE_ENDPOINT_URL = 'http://127.0.0.1:24180';
    if (!childEnv.GEMINI_API_KEY) childEnv.GEMINI_API_KEY = 'agy-byom-local';
  }
  if (exe) {
    const child = spawn(exe, ['--user-data-dir', profileDir, '--new-window'], {
      detached: true,
      stdio: 'ignore',
      env: childEnv,
    });
    child.on('error', () => {});
    child.unref();
    return { ok: true, profileDir };
  }
  if (fs.existsSync(ANTIGRAVITY_CMD)) {
    const child = spawn('cmd.exe', ['/c', ANTIGRAVITY_CMD, '--user-data-dir', profileDir, '--new-window'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: childEnv,
    });
    child.on('error', () => {});
    child.unref();
    return { ok: true, profileDir };
  }
  throw new Error('Không tìm thấy Antigravity.exe để mở cửa sổ độc lập');
}

/**
 * One sign-in button per provider and surface. Interactive sign-ins open a visible console
 * or the app itself; the user finishes them there.
 */
async function surfaceLogin(provider, surface, info = {}) {
  const safeInfo = info && typeof info === 'object' ? info : {};
  const key = `${provider}:${surface}`;
  switch (key) {
    case 'antigravity:ide':
    case 'claude:ide':
      return { ...openAntigravity(), hint: 'Đăng nhập trong Antigravity IDE vừa mở.' };
    case 'antigravity:agent':
    case 'claude:agent':
      return { ...openAgentApp(), hint: 'Đăng nhập trong app Antigravity vừa mở.' };
    case 'antigravity:cli':
    case 'claude:cli':
      return { ...openConsole('Dang nhap Antigravity CLI', fs.existsSync(status.PATHS.agy) ? status.PATHS.agy : 'agy', []), hint: 'Làm theo hướng dẫn đăng nhập trong cửa sổ agy.' };
    case 'chatgpt:ide':
    case 'chatgpt:agent':
    case 'chatgpt:cli': {
      if (!safeInfo.connected) return { ...loginChatGPT(), hint: 'Đăng nhập ChatGPT trong trình duyệt; xong thì bấm lại nút để đồng bộ.' };
      const r = await syncAntigravity();
      return { ok: r.ok, hint: r.ok ? 'Đã đồng bộ model GPT vào IDE, app và CLI. Mở lại Antigravity để thấy model.' : `Đồng bộ lỗi: ${r.output}` };
    }
    case 'codex:cli':
    case 'codex:agent':
      return { ...loginCodex(), hint: 'Đăng nhập Codex trong cửa sổ vừa mở (app và CLI dùng chung đăng nhập).' };
    case 'codex:ide':
      if (!safeInfo.ideInstalled) {
        await require('electron').shell.openExternal('https://marketplace.visualstudio.com/items?itemName=openai.chatgpt');
        return { ok: true, hint: 'Cài extension Codex cho IDE rồi bấm đăng nhập lại.' };
      }
      return { ...loginCodex(), hint: 'Extension IDE dùng chung đăng nhập với Codex CLI.' };
    case 'github:cli':
    case 'github:agent': {
      const gh = await status.getGhStatus();
      if (gh.loggedIn && !safeInfo.forceRelogin) {
        return { ok: true, hint: `Đã kết nối tài khoản GitHub (${gh.account || 'OK'}) cho CLI & Văn phòng.` };
      }
      return { ...loginGitHub(), hint: 'Mã một lần đã copy vào clipboard: trong cửa sổ bấm Enter, dán mã trên github.com và bấm Authorize.' };
    }
    case 'github:ide':
      return { ...loginGitCredential(), hint: 'Đăng nhập GitHub cho git trong cửa sổ vừa mở.' };
    default:
      throw new Error(`Không hỗ trợ ${key}`);
  }
}

function openAntigravity() {
  if (!fs.existsSync(ANTIGRAVITY_CMD)) throw new Error('Không tìm thấy Antigravity IDE');
  const child = spawn('cmd.exe', ['/c', ANTIGRAVITY_CMD], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  child.unref();
  return { ok: true };
}

function chatgptAction(action, accountId) {
  const allowed = new Set(['enable', 'disable', 'use', 'logout', 'reset-cooldown']);
  if (!allowed.has(action)) return Promise.reject(new Error('Hành động không hợp lệ'));
  if (!accountId || typeof accountId !== 'string' || !ACCOUNT_ID_RE.test(accountId)) {
    return Promise.reject(new Error('Account ID không hợp lệ'));
  }
  const exe = fs.existsSync(status.PATHS.agyByom) ? status.PATHS.agyByom : 'agy-byom';
  return new Promise((resolve) => {
    execFile(exe, ['chatgpt', action, '--account', accountId, '--json'], { timeout: 20000, windowsHide: true }, (err, stdout, stderr) => {
      const raw = String(stdout || stderr || (err && err.message) || '');
      resolve({ ok: !err, output: office.redactSecrets(raw).slice(0, 600) });
    });
  });
}

/**
 * Add an API-key provider to agy-byom. The key is passed only through a child-process
 * environment variable (never as an argument, never logged or returned).
 */
function addApiProvider(opts = {}) {
  const { id, alias, preset, model, apiKey } = opts || {};
  if (id !== undefined && id !== null && id !== '') {
    if (typeof id !== 'string' || !PROVIDER_ID_RE.test(id)) {
      return Promise.reject(new Error('Provider ID không hợp lệ'));
    }
  }
  if (alias !== undefined && alias !== null && alias !== '') {
    if (typeof alias !== 'string' || !ALIAS_RE.test(alias)) {
      return Promise.reject(new Error('Model alias không hợp lệ'));
    }
  }
  if (!PRESETS.includes(preset)) return Promise.reject(new Error('Preset không hợp lệ'));
  if (!model || typeof model !== 'string' || !/^[\w.\-/:,]+$/.test(model)) return Promise.reject(new Error('Model ID không hợp lệ'));
  if (!apiKey || typeof apiKey !== 'string' || apiKey.length < 8) return Promise.reject(new Error('API key trống'));
  const exe = fs.existsSync(status.PATHS.agyByom) ? status.PATHS.agyByom : 'agy-byom';
  const env = { ...process.env, AGY_TEAM_PROVIDER_KEY: apiKey };
  const cliArgs = ['add-provider'];
  if (id) cliArgs.push('--id', id);
  cliArgs.push('--preset', preset, '--api-key-env', 'AGY_TEAM_PROVIDER_KEY', '--model', model);
  if (alias) cliArgs.push('--alias', alias);
  cliArgs.push('--sync', '--json');
  return new Promise((resolve) => {
    execFile(
      exe,
      cliArgs,
      { timeout: 60000, windowsHide: true, env },
      (err, stdout, stderr) => {
        const scrubbed = String(stdout || stderr || (err && err.message) || '').split(apiKey).join('••••');
        resolve({ ok: !err, output: office.redactSecrets(scrubbed).slice(0, 800) });
      }
    );
  });
}

function verifyAncestorInsideRoot(realRoot, targetPath) {
  let probe = path.resolve(targetPath);
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.lstatSync(probe).isSymbolicLink()) {
    throw new Error('Thư mục profile hoặc thư mục cha không được là symlink hoặc junction');
  }
  const realAncestor = fs.realpathSync(probe);
  const ancRel = path.relative(realRoot, realAncestor);
  if (ancRel.startsWith('..') || path.isAbsolute(ancRel)) {
    throw new Error('Thư mục tổ tiên của profile thoát ra ngoài vùng dữ liệu an toàn');
  }
}

function resolveProfileDir(nick) {
  const dataDir = process.env.AGY_TEAM_DATA || path.join(os.homedir(), '.agy-team');
  fs.mkdirSync(dataDir, { recursive: true });
  const realDataDir = fs.realpathSync(dataDir);
  const nicksRoot = path.join(dataDir, 'nicks');
  if (fs.existsSync(nicksRoot)) {
    if (fs.lstatSync(nicksRoot).isSymbolicLink()) {
      throw new Error('Thư mục nicks không được là symlink hoặc junction');
    }
    const rootRel = path.relative(realDataDir, fs.realpathSync(nicksRoot));
    if (!rootRel || rootRel.startsWith('..') || path.isAbsolute(rootRel)) {
      throw new Error('Thư mục nicks thoát ra ngoài vùng dữ liệu an toàn');
    }
  } else {
    fs.mkdirSync(nicksRoot, { recursive: true });
  }
  const realRoot = fs.realpathSync(nicksRoot);

  let candidate = null;
  const rawProfileDir = typeof nick.profileDir === 'string' ? nick.profileDir.trim() : '';
  const rawNickId = typeof nick.id === 'string' ? nick.id.trim() : '';
  if (rawProfileDir && !/[\x00\r\n]/.test(rawProfileDir)) {
    candidate = path.resolve(rawProfileDir);
  } else if (rawNickId && NICK_ID_RE.test(rawNickId)) {
    candidate = path.resolve(nicksRoot, rawNickId);
  }
  if (!candidate) throw new Error('Thư mục profile của nick không hợp lệ');

  const lexRel = path.relative(path.resolve(nicksRoot), candidate);
  if (!lexRel || lexRel.startsWith('..') || path.isAbsolute(lexRel)) {
    throw new Error('Thư mục profile thoát ra ngoài vùng dữ liệu an toàn');
  }
  verifyAncestorInsideRoot(realRoot, candidate);
  fs.mkdirSync(candidate, { recursive: true });
  const realProfile = fs.realpathSync(candidate);
  const rel = path.relative(realRoot, realProfile);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Thư mục profile thoát ra ngoài vùng dữ liệu an toàn');
  }
  return realProfile;
}

async function loginNick(nick) {
  if (!nick || typeof nick !== 'object') throw new Error('Hồ sơ nick không hợp lệ');
  switch (nick.authMode) {
    case 'codex-default': {
      return {
        ...loginCodex(),
        hint: 'Đã mở cửa sổ login cho Codex #1 (phiên mặc định ~/.codex).',
      };
    }
    case 'codex-home': {
      const profileDir = resolveProfileDir(nick);
      const codexExe = status.resolveCodexBin();
      if (!codexExe) throw new Error('Không tìm thấy codex.exe');
      return {
        ...openConsole('Dang nhap Nick Codex', codexExe, ['login'], { CODEX_HOME: profileDir }),
        hint: 'Đã mở cửa sổ login cho Codex độc lập (cô lập qua CODEX_HOME riêng, chạy song song cùng Codex #1).',
      };
    }
    case 'ag-profile': {
      const r = openIsolatedAntigravity(nick);
      const accountDisplay = String(nick.email || nick.label || nick.id || '').trim();
      return {
        ...r,
        hint: accountDisplay
          ? `Đã mở cửa sổ Antigravity độc lập cho ${accountDisplay}. Đăng nhập đúng Google (${accountDisplay}) trong cửa sổ đó để chạy song song cùng Acc #1.`
          : 'Đã mở cửa sổ Antigravity #2 độc lập. Đăng nhập Google acc thứ 2 trong cửa sổ đó để chạy song song cùng Acc #1.',
      };
    }
    case 'ag-adc': {
      const profileDir = resolveProfileDir(nick);
      const gcloudExe = resolveGcloudExe();
      if (!gcloudExe) {
        return {
          ok: false,
          hint: 'Máy chưa cài Google Cloud SDK (gcloud). Chuyển sang tab "Cửa sổ AG #2" hoặc "API Key Gemini #2" ngay bên cạnh để login acc thứ 2 không cần gcloud.',
        };
      }
      return {
        ...openConsole('Dang nhap Google Cloud ADC', gcloudExe, ['auth', 'application-default', 'login'], { CLOUDSDK_CONFIG: profileDir }),
        hint: 'Đăng nhập Google Cloud ADC trong cửa sổ vừa mở.',
      };
    }
    case 'byom-chatgpt': {
      if (nick.byomAccountId) {
        const r = await chatgptAction('use', nick.byomAccountId);
        return {
          ok: r.ok,
          output: r.output,
          hint: r.ok ? 'Đã chuyển sang nick ChatGPT này trong pool agy-byom.' : `Không chuyển được nick: ${r.output}`,
        };
      }
      return { ...loginChatGPT(), hint: 'Đăng nhập ChatGPT trong trình duyệt; xong thì bấm Check lại mana.' };
    }
    case 'ag-default': {
      try {
        return {
          ...openAgentApp(),
          hint: 'Đã mở Antigravity #1 (Chính). Đăng nhập hoặc mở khung chat trực tiếp trong app.',
        };
      } catch {
        const agyExe = fs.existsSync(status.PATHS.agy) ? status.PATHS.agy : 'agy';
        return {
          ...openConsole('Dang nhap Antigravity CLI', agyExe, []),
          hint: 'Làm theo hướng dẫn đăng nhập trong cửa sổ agy.',
        };
      }
    }
    default:
      return { ok: false, hint: 'Nick này xác thực bằng API key (tạo hoặc dán lại key ở khung bên cạnh).' };
  }
}

module.exports = {
  PRESETS,
  VERIFY_GOOGLE_URL,
  openConsole,
  loginChatGPT,
  loginCodex,
  loginGitHub,
  openAntigravity,
  openAgentApp,
  openIsolatedAntigravity,
  resolveAntigravityExe,
  resolveCockpitToolsExe,
  openCockpitTools,
  verifyNickWeb,
  resolveProfileDir,
  chatgptAction,
  addApiProvider,
  surfaceLogin,
  loginNick,
};
