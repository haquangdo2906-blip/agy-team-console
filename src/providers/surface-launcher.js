'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const status = require('../lib/status');
const office = require('../lib/office');

let redactMod = null;
try {
  redactMod = require('../core/redact');
} catch {
  redactMod = null;
}

let codexManager = null;
try {
  codexManager = require('./codex-manager');
} catch {
  codexManager = null;
}

function ensureCodexAssetsSafe(profileDir) {
  if (!profileDir || !codexManager || typeof codexManager.ensureSharedCodexAssets !== 'function') {
    return { ok: false, copied: [], skipped: [] };
  }
  try {
    return codexManager.ensureSharedCodexAssets(profileDir);
  } catch {
    return { ok: false, copied: [], skipped: [] };
  }
}

function redactSecretsSafe(text) {
  if (redactMod && typeof redactMod.redactSecrets === 'function') {
    return redactMod.redactSecrets(text);
  }
  if (typeof office.redactSecrets === 'function') {
    return office.redactSecrets(text);
  }
  return String(text ?? '');
}

const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

const PRESETS = ['anthropic', 'openai', 'openrouter', 'deepseek', 'groq', 'together', 'fireworks', 'gemini', 'qwen', 'zai', 'kimi'];

const TITLE_RE = /^[A-Za-z0-9 _.-]{1,64}$/;
const EXE_UNSAFE_RE = /["&|<>^%\r\n!\x00]/;
const ARG_SAFE_RE = /^[A-Za-z0-9._:/\\=-]{1,260}$/;
const ACCOUNT_ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const ALIAS_RE = /^[a-z0-9][a-z0-9._-]{0,60}$/;
const NICK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const DIRTY_DESKTOP_ENV_EXACT = new Set([
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'ELECTRON_NO_ASAR',
  'ELECTRON_ENABLE_LOGGING',
  'ELECTRON_ENABLE_STACK_DUMPING',
  'NODE_OPTIONS',
  'CHROME_CRASHPAD_PIPE_NAME',
  'VSCODE_NLS_CONFIG',
  'VSCODE_PID',
  'VSCODE_CWD',
  'VSCODE_CLI',
  'VSCODE_CODE_CACHE_PATH',
  'VSCODE_ESM_ENTRYPOINT',
  'VSCODE_HANDLES_UNCAUGHT_ERRORS',
  'VSCODE_CRASH_REPORTER_PROCESS_TYPE',
  'ANTIGRAVITY_LS_ADDRESS',
  'ANTIGRAVITY_CSRF_TOKEN',
  'ANTIGRAVITY_CONVERSATION_ID',
  'ANTIGRAVITY_PROJECT_ID',
  'AGY_SELFTEST_DEMO_ACCOUNTS',
  'AGY_TEAM_SELFTEST_OUT',
]);

function stripLegacyByomEnv(baseEnv = process.env) {
  const clean = { ...baseEnv };
  for (const key of Object.keys(clean)) {
    const upper = key.toUpperCase();
    if (upper === 'CLOUD_CODE_URL' || upper === 'GOOGLE_GEMINI_BASE_URL' || upper === 'AICODE_ENDPOINT_URL') {
      if (typeof clean[key] === 'string' && clean[key].includes('127.0.0.1:24180')) {
        delete clean[key];
      }
    } else if (upper === 'GEMINI_API_KEY' && clean[key] === 'agy-byom-local') {
      delete clean[key];
    }
  }
  return clean;
}

/**
 * Strip inherited Electron / VSCode / Antigravity internal variables and legacy BYOM proxy vars
 * before launching external Electron apps or interactive CLI consoles.
 */
function cleanDesktopLaunchEnv(extraEnv = null, baseEnv = process.env) {
  const clean = stripLegacyByomEnv(baseEnv || {});
  for (const key of Object.keys(clean)) {
    const upper = key.toUpperCase();
    if (DIRTY_DESKTOP_ENV_EXACT.has(upper) || upper.startsWith('VSCODE_IPC_HOOK')) {
      delete clean[key];
    }
  }
  if (extraEnv && typeof extraEnv === 'object') {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v === undefined) delete clean[k];
      else clean[k] = String(v);
    }
  }
  return clean;
}

function resolveSafeDirectory(dir) {
  if (typeof dir !== 'string') return null;
  const trimmed = dir.trim();
  if (!trimmed || EXE_UNSAFE_RE.test(trimmed) || /\.asar(?:[\\/]|$)/i.test(trimmed)) {
    return null;
  }
  try {
    const resolved = path.resolve(trimmed);
    if (EXE_UNSAFE_RE.test(resolved) || /\.asar(?:[\\/]|$)/i.test(resolved)) {
      return null;
    }
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return resolved;
    }
  } catch {
    // ignore inaccessible directory
  }
  return null;
}

function resolveWorkspaceProjectDir(dir) {
  const resolved = resolveSafeDirectory(dir);
  if (!resolved) return null;
  const normalized = resolved.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  if (normalized.endsWith('\\.gemini\\antigravity\\conversations')) {
    return null;
  }
  return resolved;
}

function isFileSafe(candidate) {
  if (!candidate || typeof candidate !== 'string') return false;
  try {
    return fs.existsSync(candidate) && fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function resolveExecutableOnPath(cmdName, baseEnv = process.env) {
  if (!cmdName || typeof cmdName !== 'string') return null;
  const trimmed = cmdName.trim();
  if (!trimmed) return null;
  if (path.isAbsolute(trimmed)) {
    return isFileSafe(trimmed) ? trimmed : null;
  }
  const hasExt = Boolean(path.extname(trimmed));
  const rawExts = String((baseEnv && (baseEnv.PATHEXT || baseEnv.PathExt)) || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((e) => e.trim())
    .filter(Boolean);
  const exts = hasExt ? [''] : ['', ...rawExts];
  const rawPath = String((baseEnv && (baseEnv.PATH || baseEnv.Path)) || '');
  const sysRoot = (baseEnv && (baseEnv.SystemRoot || baseEnv.WINDIR)) || 'C:\\Windows';
  const dirs = [
    ...rawPath
      .split(path.delimiter)
      .map((d) => d.trim().replace(/^"+|"+$/g, '').trim())
      .filter(Boolean),
    path.join(sysRoot, 'System32'),
  ];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.resolve(dir, `${trimmed}${ext}`);
      if (isFileSafe(full)) return full;
    }
  }
  return null;
}

/**
 * Open a visible console window running an interactive login or CLI session.
 * Input validation throws synchronously; spawn lifecycle returns a Promise that rejects if spawn fails.
 */
function openConsole(title, exe, args = [], extraEnv = null, cwd = null, internalOpts = null) {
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

  const childEnv = cleanDesktopLaunchEnv(extraEnv);
  let targetExe = exe.trim();
  if (!path.isAbsolute(targetExe) && !(internalOpts && typeof internalOpts.spawnFn === 'function')) {
    const resolvedRelative = resolveExecutableOnPath(targetExe, childEnv);
    if (!resolvedRelative) {
      return Promise.reject(new Error(`Không tìm thấy ${targetExe}`));
    }
    if (EXE_UNSAFE_RE.test(resolvedRelative)) {
      return Promise.reject(new Error('Đường dẫn thực thi không hợp lệ'));
    }
    targetExe = resolvedRelative;
  }

  const validCwd = resolveSafeDirectory(cwd);
  const homeCwd = resolveSafeDirectory(os.homedir());
  const safeCwd = validCwd || homeCwd || os.homedir();
  const quotedArgs = args.map((a) => `"${a}"`).join(' ');
  const innerCmd = `title ${title} & "${targetExe}"${quotedArgs ? ` ${quotedArgs}` : ''}`;
  const minPart = internalOpts && internalOpts.minimized === true ? ' /min' : '';
  const startDirPart = validCwd || homeCwd ? ` /d "${validCwd || homeCwd}"` : '';
  const isBatchMode = internalOpts && internalOpts.closeOnExit === true ? '/c' : '/k';
  const outerCmd = `"start "${title}"${minPart}${startDirPart} cmd.exe /d /s ${isBatchMode} "${innerCmd}""`;

  const comSpec =
    (internalOpts && typeof internalOpts.comSpec === 'string' && internalOpts.comSpec) ||
    process.env.ComSpec ||
    'cmd.exe';
  const spawnImpl = internalOpts && typeof internalOpts.spawnFn === 'function' ? internalOpts.spawnFn : spawn;

  return new Promise((resolve, reject) => {
    let settled = false;
    let child;
    try {
      child = spawnImpl(comSpec, ['/d', '/s', '/c', outerCmd], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true,
        cwd: safeCwd,
        env: childEnv,
      });
    } catch (err) {
      reject(err);
      return;
    }
    if (!child || typeof child.once !== 'function') {
      reject(new Error('Không khởi tạo được tiến trình console'));
      return;
    }
    const onError = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const onSpawn = () => {
      if (settled) return;
      settled = true;
      child.removeListener('error', onError);
      child.on('error', () => {});
      if (typeof child.unref === 'function') child.unref();
      resolve({ ok: true, pid: child.pid || null });
    };
    child.once('error', onError);
    child.once('spawn', onSpawn);
  });
}

async function loginCodex() {
  const exe = status.resolveCodexBin();
  if (!exe) throw new Error('Không tìm thấy codex.exe');
  return openConsole('Dang nhap Codex', exe, ['login']);
}

async function loginChatGPT() {
  return loginCodex();
}

async function loginGitHub() {
  return openConsole('Dang nhap GitHub CLI', status.resolveGh(), ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web', '-c']);
}

async function loginGitCredential() {
  return openConsole('Dang nhap Git IDE', 'git', ['credential-manager', 'github', 'login']);
}

function bringWindowToFrontWin32(processHints = [], opts = {}) {
  if (process.platform !== 'win32') return false;
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const targetPid = Number.isInteger(safeOpts.targetPid) && safeOpts.targetPid > 0 ? safeOpts.targetPid : 0;
  const strictPid = Boolean(safeOpts.strictPid);
  const walkAncestors = Boolean(safeOpts.walkAncestors);
  if (strictPid && targetPid <= 0) {
    return false;
  }
  const hints = (Array.isArray(processHints) ? processHints : [processHints])
    .filter((h) => typeof h === 'string' && TITLE_RE.test(h.trim()))
    .map((h) => h.trim());
  if (!hints.length && targetPid <= 0) return false;
  if (
    process.argv.includes('--selftest') ||
    process.env.NODE_TEST_CONTEXT ||
    process.env.AGY_SELFTEST_DEMO_ACCOUNTS === '1'
  ) {
    return false;
  }

  const psArray = hints.map((h) => `'${h.replace(/'/g, "''")}'`).join(',');
  const psScript = [
    `$targetPid = ${targetPid}`,
    `$strictPid = $${strictPid ? 'true' : 'false'}`,
    `$walkAncestors = $${walkAncestors ? 'true' : 'false'}`,
    `$hints = @(${psArray})`,
    `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class AgyWin32Fg { [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); }' -ErrorAction SilentlyContinue`,
    `$ws = New-Object -ComObject WScript.Shell`,
    `for ($attempt = 0; $attempt -lt 6; $attempt++) {`,
    `  $procs = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -ne 'AGY Team Console' }`,
    `  if ($targetPid -gt 0) {`,
    `    $candidatePids = New-Object System.Collections.Generic.HashSet[int]`,
    `    [void]$candidatePids.Add($targetPid)`,
    `    if ($walkAncestors) {`,
    `      $cur = $targetPid`,
    `      for ($hop = 0; $hop -lt 8 -and $cur -gt 0; $hop++) {`,
    `        $wp = Get-CimInstance Win32_Process -Filter "ProcessId = $cur" -ErrorAction SilentlyContinue`,
    `        if (-not $wp) { break }`,
    `        if ($wp.Name -match '^Antigravity( IDE)?\\.exe$') { [void]$candidatePids.Add([int]$wp.ProcessId) }`,
    `        $cur = [int]$wp.ParentProcessId`,
    `      }`,
    `    } else {`,
    `      $childPids = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $targetPid" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ProcessId)`,
    `      foreach ($cp in $childPids) { [void]$candidatePids.Add([int]$cp) }`,
    `    }`,
    `    $exact = $procs | Where-Object { $candidatePids.Contains([int]$_.Id) } | Select-Object -First 1`,
    `    if ($exact) {`,
    `      if ([AgyWin32Fg]::IsIconic($exact.MainWindowHandle)) { [void][AgyWin32Fg]::ShowWindowAsync($exact.MainWindowHandle, 9) } else { [void][AgyWin32Fg]::ShowWindowAsync($exact.MainWindowHandle, 5) }`,
    `      [void]$ws.AppActivate($exact.Id)`,
    `      [void][AgyWin32Fg]::SetForegroundWindow($exact.MainWindowHandle)`,
    `      exit 0`,
    `    }`,
    `    if ($strictPid) { Start-Sleep -Milliseconds 250; continue }`,
    `  }`,
    `  foreach ($h in $hints) {`,
    `    $m = $null`,
    `    if ($h -eq 'Antigravity IDE') {`,
    `      $m = $procs | Where-Object { $_.ProcessName -eq 'Antigravity IDE' -or ($_.Path -and $_.Path -like '*\\Antigravity IDE\\*') } | Select-Object -First 1`,
    `    } elseif ($h -eq 'Antigravity') {`,
    `      $m = $procs | Where-Object { $_.ProcessName -eq 'Antigravity' -and (-not $_.Path -or $_.Path -notlike '*\\Antigravity IDE\\*') } | Select-Object -First 1`,
    `    } else {`,
    `      $m = $procs | Where-Object { $_.ProcessName -eq $h -or $_.MainWindowTitle -like "*$h*" } | Select-Object -First 1`,
    `    }`,
    `    if ($m) {`,
    `      if ([AgyWin32Fg]::IsIconic($m.MainWindowHandle)) { [void][AgyWin32Fg]::ShowWindowAsync($m.MainWindowHandle, 9) } else { [void][AgyWin32Fg]::ShowWindowAsync($m.MainWindowHandle, 5) }`,
    `      [void]$ws.AppActivate($m.Id)`,
    `      [void][AgyWin32Fg]::SetForegroundWindow($m.MainWindowHandle)`,
    `      exit 0`,
    `    }`,
    `  }`,
    `  Start-Sleep -Milliseconds 220`,
    `}`,
    `if (-not $strictPid) { foreach ($h in $hints) { if ($ws.AppActivate($h)) { exit 0 } } }`,
  ].join('; ');

  const timer = setTimeout(() => {
    try {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
        {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        }
      );
      child.on('error', () => {});
      child.unref();
    } catch {
      // ignore focus helper errors
    }
  }, 350);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return true;
}

/**
 * Bring the exact Antigravity window that received a dispatched prompt to the foreground,
 * scoped strictly by the receiving daemon/window PID. Never guesses by process name when PID is unknown.
 */
function bringAgToFront(opts = {}) {
  const safeOpts = typeof opts === 'number' ? { targetPid: opts } : opts && typeof opts === 'object' ? opts : {};
  const targetPid = Number.isInteger(safeOpts.targetPid) && safeOpts.targetPid > 0 ? safeOpts.targetPid : 0;
  if (targetPid <= 0) {
    return false;
  }
  return bringWindowToFrontWin32(['Antigravity', 'Antigravity IDE'], {
    targetPid,
    strictPid: true,
    walkAncestors: true,
  });
}

function spawnDesktopBinary(exePath, args = [], cwd = null, extraEnv = null) {
  const safeCwd = resolveSafeDirectory(cwd) || resolveSafeDirectory(os.homedir()) || os.homedir();
  const childEnv = cleanDesktopLaunchEnv(extraEnv);
  if (/\.(?:cmd|bat)$/i.test(exePath)) {
    if (EXE_UNSAFE_RE.test(exePath) || args.some((a) => typeof a !== 'string' || EXE_UNSAFE_RE.test(a))) {
      throw new Error('Tham số thực thi script không hợp lệ');
    }
    const quotedArgs = args.map((a) => `"${a}"`).join(' ');
    const cmdLine = `""${exePath}"${quotedArgs ? ` ${quotedArgs}` : ''}"`;
    const child = spawn('cmd.exe', ['/d', '/s', '/c', cmdLine], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
      cwd: safeCwd,
      env: childEnv,
    });
    child.on('error', () => {});
    child.unref();
    return { pid: child.pid || null };
  }
  const child = spawn(exePath, args, {
    detached: true,
    stdio: 'ignore',
    cwd: safeCwd,
    env: childEnv,
  });
  child.on('error', () => {});
  child.unref();
  return { pid: child.pid || null };
}

function openApp(exePath) {
  if (!fs.existsSync(exePath)) throw new Error(`Không tìm thấy ${exePath}`);
  spawnDesktopBinary(exePath, [], os.homedir());
  return { ok: true };
}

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
    path.join(localAppData, 'Cockpit Tools', 'cockpit-tools.exe'),
    path.join(localAppData, 'Programs', 'Cockpit Tools', 'Cockpit Tools.exe'),
    path.join(localAppData, 'Programs', 'Cockpit Tools', 'cockpit-tools.exe'),
    path.join(localAppData, 'Programs', 'cockpit-tools', 'Cockpit Tools.exe'),
    path.join(localAppData, 'Programs', 'cockpit-tools', 'cockpit-tools.exe'),
    path.join(programFiles, 'Cockpit Tools', 'Cockpit Tools.exe'),
    path.join(programFiles, 'Cockpit Tools', 'cockpit-tools.exe'),
  ];

  const packagesDir = path.join(localAppData, 'Packages');
  try {
    if (fs.existsSync(packagesDir)) {
      for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^OpenAI\.Codex_/i.test(entry.name)) continue;
        const pkgLocal = path.join(packagesDir, entry.name, 'LocalCache', 'Local');
        candidates.push(
          path.join(pkgLocal, 'Cockpit Tools', 'cockpit-tools.exe'),
          path.join(pkgLocal, 'Cockpit Tools', 'Cockpit Tools.exe'),
          path.join(pkgLocal, 'Programs', 'Cockpit Tools', 'cockpit-tools.exe'),
          path.join(pkgLocal, 'Programs', 'Cockpit Tools', 'Cockpit Tools.exe')
        );
      }
    }
  } catch {
    // ignore inaccessible Packages directory
  }

  for (const candidate of candidates) {
    if (isFileSafe(candidate)) return candidate;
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
  if (nick && nick.authMode === 'ag-profile' && (resolveAgAgentExe() || resolveAgIdeExe())) {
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

/**
 * Resolve Antigravity IDE binary ONLY inside `Antigravity IDE` installation directories.
 * Never returns the standalone Antigravity Agent (`Programs\antigravity\Antigravity.exe`).
 */
function resolveAgIdeExe(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const localAppData =
    safeOpts.localAppData !== undefined ? safeOpts.localAppData : process.env.LOCALAPPDATA || LOCALAPPDATA;
  const programFiles =
    safeOpts.programFiles !== undefined ? safeOpts.programFiles : process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 =
    safeOpts.programFilesX86 !== undefined
      ? safeOpts.programFilesX86
      : process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

  const ideRoots = [];
  if (localAppData) ideRoots.push(path.join(localAppData, 'Programs', 'Antigravity IDE'));
  if (programFiles) ideRoots.push(path.join(programFiles, 'Antigravity IDE'));
  if (programFilesX86) ideRoots.push(path.join(programFilesX86, 'Antigravity IDE'));

  const relativePriority = [
    ['Antigravity IDE.exe'],
    ['Antigravity.exe'],
    ['bin', 'antigravity-ide.cmd'],
    ['bin', 'antigravity.cmd'],
  ];

  for (const relParts of relativePriority) {
    for (const root of ideRoots) {
      const candidate = path.join(root, ...relParts);
      if (isFileSafe(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Resolve standalone Antigravity Agent desktop app (`Antigravity.exe`),
 * strictly excluding `Antigravity IDE` directories.
 */
function resolveAgAgentExe(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const localAppData =
    safeOpts.localAppData !== undefined ? safeOpts.localAppData : process.env.LOCALAPPDATA || LOCALAPPDATA;
  const programFiles =
    safeOpts.programFiles !== undefined ? safeOpts.programFiles : process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 =
    safeOpts.programFilesX86 !== undefined
      ? safeOpts.programFilesX86
      : process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

  const candidates = [];
  if (localAppData) {
    candidates.push(
      path.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe'),
      path.join(localAppData, 'Antigravity', 'Antigravity.exe')
    );
  }
  if (programFiles) {
    candidates.push(path.join(programFiles, 'Antigravity', 'Antigravity.exe'));
  }
  if (programFilesX86) {
    candidates.push(path.join(programFilesX86, 'Antigravity', 'Antigravity.exe'));
  }

  for (const candidate of candidates) {
    if (!candidate || /antigravity ide/i.test(candidate)) continue;
    if (isFileSafe(candidate)) return candidate;
  }
  return null;
}

function resolveAntigravityExe(opts = {}) {
  return resolveAgAgentExe(opts);
}

/**
 * Resolve Antigravity CLI (`agy.exe`) across standard install locations and PATH.
 */
function resolveAgCliExe(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const localAppData =
    safeOpts.localAppData !== undefined ? safeOpts.localAppData : process.env.LOCALAPPDATA || LOCALAPPDATA;
  const pathEnv = safeOpts.pathEnv !== undefined ? safeOpts.pathEnv : process.env.PATH;

  const candidates = [];
  if (localAppData) {
    candidates.push(
      path.join(localAppData, 'agy', 'bin', 'agy.exe'),
      path.join(localAppData, 'Programs', 'antigravity', 'bin', 'agy.exe'),
      path.join(localAppData, 'Programs', 'Antigravity IDE', 'bin', 'agy.exe')
    );
  }
  for (const candidate of candidates) {
    if (isFileSafe(candidate)) return candidate;
  }

  const pathDirs = String(pathEnv || '')
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"+|"+$/g, '').trim())
    .filter(Boolean);
  for (const dir of pathDirs) {
    const full = path.join(dir, 'agy.exe');
    if (isFileSafe(full)) return full;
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
  const pathDirs = String(process.env.PATH || '')
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"+|"+$/g, '').trim())
    .filter(Boolean);
  for (const d of pathDirs) {
    for (const name of ['gcloud.cmd', 'gcloud.exe', 'gcloud']) {
      const full = path.join(d, name);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

function openAgIde(opts = {}) {
  const rawProjectDir =
    typeof opts === 'string'
      ? opts
      : opts && typeof opts === 'object' && typeof opts.projectDir === 'string'
      ? opts.projectDir
      : undefined;
  const newWindow = Boolean(opts && typeof opts === 'object' && opts.newWindow === true);
  // Never pass untrusted caller opts into resolveAgIdeExe()
  const exe = resolveAgIdeExe();
  if (!exe) {
    throw new Error('Không tìm thấy Antigravity IDE trên máy');
  }
  const validProjectDir = resolveWorkspaceProjectDir(rawProjectDir);
  const ideArgs = [];
  if (newWindow) ideArgs.push('--new-window');
  if (validProjectDir) ideArgs.push(validProjectDir);
  const spawned = spawnDesktopBinary(exe, ideArgs, validProjectDir || os.homedir());
  bringWindowToFrontWin32(['Antigravity IDE'], { targetPid: spawned.pid, strictPid: false });
  return {
    ok: true,
    surface: 'ide',
    exe,
    hint: 'Đã mở Antigravity IDE!',
  };
}

function openAgentApp(opts = {}) {
  const newWindow = Boolean(opts && typeof opts === 'object' && opts.newWindow === true);
  // Never pass untrusted caller opts into resolveAgAgentExe()
  const exe = resolveAgAgentExe();
  if (!exe) {
    throw new Error('Không tìm thấy AG Agent gốc (Antigravity.exe) trên máy');
  }
  const agentArgs = newWindow ? ['--new-window'] : [];
  const spawned = spawnDesktopBinary(exe, agentArgs, os.homedir());
  bringWindowToFrontWin32(['Antigravity'], { targetPid: spawned.pid, strictPid: false });
  return {
    ok: true,
    surface: 'agent',
    exe,
    hint: 'Đã mở AG Agent gốc (Antigravity App)!',
  };
}

async function openAgCli(opts = {}) {
  const rawProjectDir =
    typeof opts === 'string'
      ? opts
      : opts && typeof opts === 'object' && typeof opts.projectDir === 'string'
      ? opts.projectDir
      : undefined;
  // Never pass untrusted caller opts into resolveAgCliExe()
  const cliExe = resolveAgCliExe();
  if (!cliExe) {
    throw new Error('Không tìm thấy Antigravity CLI (agy.exe) trên máy');
  }
  const validProjectDir = resolveWorkspaceProjectDir(rawProjectDir);
  await openConsole('Antigravity CLI', cliExe, [], null, validProjectDir || os.homedir());
  return {
    ok: true,
    surface: 'cli',
    exe: cliExe,
    hint: 'Đã mở cửa sổ Antigravity CLI (agy)!',
  };
}

function openDefaultAntigravitySurface(opts = {}) {
  if (resolveAgAgentExe()) {
    return openAgentApp(opts);
  }
  if (resolveAgIdeExe()) {
    return openAgIde(opts);
  }
  throw new Error('Không tìm thấy Antigravity trên máy');
}

function openAntigravity(opts = {}) {
  return openDefaultAntigravitySurface(opts);
}

function openIsolatedAntigravity(nick, opts = {}) {
  const profileDir = resolveProfileDir(nick);
  fs.mkdirSync(path.join(profileDir, 'User'), { recursive: true });
  const exe = resolveAgAgentExe() || resolveAgIdeExe();
  if (!exe) {
    throw new Error('Không tìm thấy Antigravity.exe để mở cửa sổ độc lập');
  }
  const args = ['--user-data-dir', profileDir, '--new-window'];
  const validProjectDir = resolveWorkspaceProjectDir(opts && opts.projectDir);
  if (validProjectDir) args.push(validProjectDir);
  const spawned = spawnDesktopBinary(exe, args, validProjectDir || os.homedir());
  if (spawned && spawned.pid) {
    bringWindowToFrontWin32(['Antigravity', 'Antigravity IDE'], { targetPid: spawned.pid, strictPid: true });
  }
  return { ok: true, profileDir, pid: (spawned && spawned.pid) || null };
}

async function openIsolatedCodex(nick, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const codexExe = status.resolveCodexBin();
  if (!codexExe) {
    throw new Error('Không tìm thấy codex.exe trên máy');
  }
  const profileDir = resolveProfileDir(nick);
  ensureCodexAssetsSafe(profileDir);
  const title = typeof safeOpts.title === 'string' && safeOpts.title.trim() ? safeOpts.title.trim() : 'GPT Codex Profile';
  const args = Array.isArray(safeOpts.args) ? safeOpts.args : [];
  const validProjectDir = resolveWorkspaceProjectDir(safeOpts.projectDir);
  const r = await openConsole(title, codexExe, args, { CODEX_HOME: profileDir }, validProjectDir || null);
  return {
    ...r,
    mode: 'codex-isolated',
    profileDir,
  };
}

async function openNickWindow(nick) {
  if (!nick || typeof nick !== 'object') {
    throw new Error('Hồ sơ nick không hợp lệ');
  }
  const id = String(nick.id || '').trim();
  const display = String(nick.email || nick.label || id || 'tài khoản').trim();
  const provider = String(nick.provider || '').toLowerCase();
  const authMode = String(nick.authMode || '').trim();

  if (authMode === 'ag-default' || (provider === 'antigravity' && nick.isCurrent && authMode !== 'ag-profile')) {
    const r = openDefaultAntigravitySurface();
    return {
      ...r,
      mode: 'ag-default',
      hint: `Đã mở cửa sổ Antigravity cho ${display}.`,
    };
  }

  if (authMode === 'ag-profile' || /^ag-ck-[a-z0-9_-]+$/i.test(id)) {
    const r = openIsolatedAntigravity(nick);
    return {
      ...r,
      mode: 'ag-isolated',
      hint: `Đã mở cửa sổ Antigravity độc lập cho ${display}.`,
    };
  }

  if (authMode === 'ag-adc') {
    const profileDir = resolveProfileDir(nick);
    const agyExe = resolveAgCliExe() || (fs.existsSync(status.PATHS.agy) ? status.PATHS.agy : 'agy');
    const extraEnv = { CLOUDSDK_CONFIG: profileDir };
    if (nick.gcpProject) extraEnv.GOOGLE_CLOUD_QUOTA_PROJECT = String(nick.gcpProject);
    const r = await openConsole('Antigravity ADC', agyExe, [], extraEnv);
    return {
      ...r,
      mode: 'ag-adc',
      profileDir,
      hint: `Đã mở cửa sổ Antigravity CLI (Google Cloud ADC) cho ${display}.`,
    };
  }

  if (
    provider === 'gpt' ||
    provider === 'codex' ||
    provider === 'chatgpt' ||
    authMode === 'codex-default' ||
    authMode === 'codex-home' ||
    /^cx-ck-[a-z0-9_-]+$/i.test(id)
  ) {
    const codexExe = status.resolveCodexBin();
    if (!codexExe) {
      throw new Error('Không tìm thấy codex.exe trên máy');
    }
    if (authMode === 'codex-home' || (nick.profileDir && authMode !== 'codex-default' && !nick.isCurrent)) {
      const r = await openIsolatedCodex(nick, { title: 'GPT Codex Profile', args: [] });
      return {
        ...r,
        hint: `Đã mở cửa sổ GPT · Codex độc lập cho ${display}.`,
      };
    }
    const r = await openConsole('GPT Codex', codexExe, []);
    return {
      ...r,
      mode: 'codex-default',
      hint: `Đã mở cửa sổ GPT · Codex (${display}).`,
    };
  }

  const r = openDefaultAntigravitySurface();
  return {
    ...r,
    mode: 'ag-default',
    hint: `Đã mở Antigravity cho ${display}.`,
  };
}

/**
 * One sign-in button per provider and surface. Interactive sign-ins open a visible console
 * or the app itself; the user finishes them there.
 */
async function surfaceLogin(provider, surface, info = {}) {
  const safeInfo = info && typeof info === 'object' ? info : {};
  const safeProjectDir = typeof safeInfo.projectDir === 'string' ? safeInfo.projectDir : undefined;
  const key = `${provider}:${surface}`;
  switch (key) {
    case 'antigravity:ide':
    case 'claude:ide':
      return openAgIde({ projectDir: safeProjectDir });
    case 'antigravity:agent':
    case 'claude:agent':
      return openAgentApp();
    case 'antigravity:cli':
    case 'claude:cli':
      return openAgCli({ projectDir: safeProjectDir });
    case 'gpt:cli':
    case 'gpt:agent':
    case 'chatgpt:cli':
    case 'chatgpt:agent':
    case 'chatgpt:ide':
    case 'codex:cli':
    case 'codex:agent':
      return { ...(await loginCodex()), hint: 'Đăng nhập GPT · Codex trong cửa sổ vừa mở (app và CLI dùng chung đăng nhập).' };
    case 'gpt:ide':
    case 'codex:ide':
      if (!safeInfo.ideInstalled) {
        await openExternalSafe('https://marketplace.visualstudio.com/items?itemName=openai.chatgpt');
        return { ok: true, hint: 'Cài extension GPT · Codex cho IDE rồi bấm đăng nhập lại.' };
      }
      return { ...(await loginCodex()), hint: 'Extension IDE dùng chung đăng nhập với GPT · Codex CLI.' };
    case 'github:cli':
    case 'github:agent': {
      const gh = await status.getGhStatus();
      if (gh.loggedIn && !safeInfo.forceRelogin) {
        return { ok: true, hint: `Đã kết nối tài khoản GitHub (${gh.account || 'OK'}) cho CLI & Văn phòng.` };
      }
      return { ...(await loginGitHub()), hint: 'Mã một lần đã copy vào clipboard: trong cửa sổ bấm Enter, dán mã trên github.com và bấm Authorize.' };
    }
    case 'github:ide':
      return { ...(await loginGitCredential()), hint: 'Đăng nhập GitHub cho git trong cửa sổ vừa mở.' };
    default:
      throw new Error(`Không hỗ trợ ${key}`);
  }
}

function chatgptAction(action, accountId) {
  const allowed = new Set(['enable', 'disable', 'use', 'logout', 'reset-cooldown']);
  if (!allowed.has(action)) return Promise.reject(new Error('Hành động không hợp lệ'));
  if (!accountId || typeof accountId !== 'string' || !ACCOUNT_ID_RE.test(accountId)) {
    return Promise.reject(new Error('Account ID không hợp lệ'));
  }
  const exe = status.PATHS && status.PATHS.agyByom && fs.existsSync(status.PATHS.agyByom) ? status.PATHS.agyByom : 'agy-byom';
  return new Promise((resolve) => {
    execFile(exe, ['chatgpt', action, '--account', accountId, '--json'], { timeout: 20000, windowsHide: true }, (err, stdout, stderr) => {
      const raw = String(stdout || stderr || (err && err.message) || '');
      resolve({ ok: !err, output: redactSecretsSafe(raw).slice(0, 600) });
    });
  });
}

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
  const exe = status.PATHS && status.PATHS.agyByom && fs.existsSync(status.PATHS.agyByom) ? status.PATHS.agyByom : 'agy-byom';
  const env = { ...process.env, AGY_TEAM_PROVIDER_KEY: apiKey };
  const cliArgs = ['add-provider'];
  if (id) cliArgs.push('--id', id);
  cliArgs.push('--preset', preset, '--api-key-env', 'AGY_TEAM_PROVIDER_KEY', '--model', model);
  if (alias) cliArgs.push('--alias', alias);
  cliArgs.push('--sync', '--json');
  return new Promise((resolve) => {
    execFile(exe, cliArgs, { timeout: 60000, windowsHide: true, env }, (err, stdout, stderr) => {
      const scrubbed = String(stdout || stderr || (err && err.message) || '').split(apiKey).join('••••');
      resolve({ ok: !err, output: redactSecretsSafe(scrubbed).slice(0, 800) });
    });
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
        ...(await loginCodex()),
        hint: 'Đã mở cửa sổ login cho GPT · Codex #1 (phiên mặc định ~/.codex).',
      };
    }
    case 'codex-home': {
      const r = await openIsolatedCodex(nick, { title: 'Dang nhap Nick Codex', args: ['login'] });
      return {
        ...r,
        hint: 'Đã mở cửa sổ login cho GPT · Codex độc lập (cô lập qua CODEX_HOME riêng, chạy song song cùng Codex #1).',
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
          hint: 'Máy chưa cài Google Cloud SDK (gcloud). Hãy chuyển sang chế độ Cửa sổ Antigravity #2 để đăng nhập song song không cần gcloud.',
        };
      }
      return {
        ...(await openConsole('Dang nhap Google Cloud ADC', gcloudExe, ['auth', 'application-default', 'login'], { CLOUDSDK_CONFIG: profileDir })),
        hint: 'Đăng nhập Google Cloud ADC trong cửa sổ vừa mở.',
      };
    }
    case 'ag-default': {
      try {
        return {
          ...openDefaultAntigravitySurface(),
          hint: 'Đã mở Antigravity #1 (Chính). Đăng nhập hoặc mở khung chat trực tiếp trong app.',
        };
      } catch {
        return {
          ...(await openAgCli()),
          hint: 'Làm theo hướng dẫn đăng nhập trong cửa sổ agy.',
        };
      }
    }
    default:
      return openNickWindow(nick);
  }
}

module.exports = {
  PRESETS,
  VERIFY_GOOGLE_URL,
  COCKPIT_TOOLS_URL,
  cleanDesktopLaunchEnv,
  resolveSafeDirectory,
  resolveWorkspaceProjectDir,
  resolveExecutableOnPath,
  bringWindowToFrontWin32,
  bringAgToFront,
  openConsole,
  loginChatGPT,
  loginCodex,
  loginGitHub,
  loginGitCredential,
  openAgIde,
  openAgAgent: openAgentApp,
  openAgCli,
  openDefaultAntigravitySurface,
  openAntigravity,
  openAgentApp,
  openIsolatedAntigravity,
  openIsolatedCodex,
  openNickWindow,
  resolveAgIdeExe,
  resolveAgAgentExe,
  resolveAgCliExe,
  resolveAntigravityExe,
  resolveGcloudExe,
  resolveCockpitToolsExe,
  openCockpitTools,
  verifyNickWeb,
  resolveProfileDir,
  chatgptAction,
  addApiProvider,
  surfaceLogin,
  loginNick,
};
