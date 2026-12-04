'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const sysStatus = require('./status');

const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const INSTALL_DIR = path.join(LOCALAPPDATA, 'agent-office');
const PORT = 4600;
const URL = `http://localhost:${PORT}`;
const DEFAULT_LOW_LAG = true;
const DEMO_FLOOR = path.join(os.homedir(), '.gemini', 'antigravity', 'scratch', 'multiagent-codex-demo', 'repo');
const DEFAULT_FLOOR = fs.existsSync(DEMO_FLOOR) ? DEMO_FLOOR : os.homedir();

let child = null;
let activeFloor = null;
let logTail = [];
let lastUpAt = 0;

function normalizeFloorPath(p) {
  const resolved = path.resolve(String(p));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function canAutoLoginFloor(floor) {
  if (!floor || typeof floor !== 'string') return false;
  return Boolean(
    child &&
      child.exitCode === null &&
      activeFloor &&
      normalizeFloorPath(activeFloor) === normalizeFloorPath(floor)
  );
}

function redactSecrets(text) {
  if (text == null) return '';
  return String(text)
    .replace(/GH_TOKEN=\S+/gi, 'GH_TOKEN=••••')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ••••')
    .replace(/(["'](?:password|csrfToken|auth_token)["']\s*[:=]\s*)(["'])[^"']*\2/gi, '$1$2••••$2')
    .replace(/((?:password|csrfToken|auth_token|x-antigravity-csrf-token)\s*[:=]\s*)\S+/gi, '$1••••')
    .replace(/(key=)[^\s&#]+/gi, '$1••••')
    .replace(/github_pat_[A-Za-z0-9_]{20,}/g, '••••')
    .replace(/gh[pousr]_[A-Za-z0-9]{20,}/g, '••••')
    .replace(/sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g, '••••')
    .replace(/AIza[0-9A-Za-z_-]{30,}/g, '••••');
}

function entryPath() {
  try {
    const tag = fs.readFileSync(path.join(INSTALL_DIR, 'current'), 'utf8').trim();
    const entry = path.join(INSTALL_DIR, 'versions', tag, 'bin', 'agent-office.js');
    return fs.existsSync(entry) ? { tag, entry } : null;
  } catch {
    return null;
  }
}

async function isUp() {
  if (lastUpAt > 0 && Date.now() - lastUpAt < 1000 && (!child || child.exitCode === null)) {
    return true;
  }
  try {
    const r = await fetch(`${URL}/api/login`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
    });
    if (r.status !== 200) {
      lastUpAt = 0;
      return false;
    }
    const ct =
      r.headers && typeof r.headers.get === 'function'
        ? r.headers.get('content-type')
        : r.headers && (r.headers['content-type'] || r.headers['Content-Type']);
    if (!ct || !String(ct).toLowerCase().includes('application/json')) {
      lastUpAt = 0;
      return false;
    }
    const body = await r.json();
    const up = Boolean(body && typeof body === 'object' && typeof body.accounts === 'boolean' && typeof body.shared === 'boolean');
    lastUpAt = up ? Date.now() : 0;
    return up;
  } catch {
    lastUpAt = 0;
    return false;
  }
}

/** The shared office password for a floor started with [dir]: <dir>/.agent-office/config.json. Never logged. */
function readPassword(floor) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(floor, '.agent-office', 'config.json'), 'utf8'));
    return typeof cfg.password === 'string' ? cfg.password : null;
  } catch {
    return null;
  }
}

function excludeFromGit(floor) {
  const exclude = path.join(floor, '.git', 'info', 'exclude');
  try {
    if (!fs.existsSync(exclude)) return;
    const text = fs.readFileSync(exclude, 'utf8');
    if (!/^\.agent-office\/?\s*$/m.test(text)) fs.appendFileSync(exclude, `\n.agent-office/\n`);
  } catch {
    // not a git repo; nothing to do
  }
}

async function status(floor) {
  const e = entryPath();
  const startedByApp = Boolean(child && child.exitCode === null);
  return {
    installed: Boolean(e),
    version: e ? e.tag : null,
    running: await isUp(),
    startedByApp,
    activeFloor: startedByApp ? activeFloor : null,
    url: URL,
    floor,
    lowLagDefault: DEFAULT_LOW_LAG,
    hasPassword: Boolean(readPassword(floor)),
    log: logTail.slice(-12).map(redactSecrets),
  };
}

async function start(floor, agent = 'codex') {
  if (await isUp()) return { ok: true, already: true };
  const e = entryPath();
  if (!e) throw new Error('Agent Office chưa được cài (chạy install.ps1).');
  if (!floor || typeof floor !== 'string' || !fs.existsSync(floor) || !fs.statSync(floor).isDirectory()) {
    throw new Error('Thư mục floor không tồn tại.');
  }
  const resolvedFloor = path.resolve(floor);
  const safeAgent = typeof agent === 'string' && /^[a-z0-9_-]{1,32}$/i.test(agent) ? agent : 'codex';
  excludeFromGit(resolvedFloor);
  logTail = [];
  lastUpAt = 0;
  const childEnv = { ...process.env, AGENT_OFFICE_NO_OPEN: '1' };
  if (!childEnv.GH_TOKEN) {
    const gitCred = await sysStatus.readGitCredentialGithub();
    if (gitCred && gitCred.password) childEnv.GH_TOKEN = gitCred.password;
  }
  // Real Node, not Electron's binary: the office's node-pty is built for Node's ABI.
  const spawned = spawn('node.exe', [e.entry, resolvedFloor, '--no-open', '--agent', safeAgent, '--port', String(PORT)], {
    cwd: resolvedFloor,
    windowsHide: true,
    env: childEnv,
  });
  child = spawned;
  activeFloor = resolvedFloor;
  const onData = (d) => {
    String(d)
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .forEach((l) => logTail.push(redactSecrets(l)));
    logTail = logTail.slice(-50);
  };
  spawned.stdout.on('data', onData);
  spawned.stderr.on('data', onData);
  spawned.on('error', (err) => logTail.push(redactSecrets(`(agent-office lỗi: ${err.message})`)));
  spawned.on('exit', (code) => {
    if (child === spawned) activeFloor = null;
    lastUpAt = 0;
    logTail.push(redactSecrets(`(agent-office thoát, mã ${code})`));
  });
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (child === spawned && child.exitCode === null && (await isUp())) {
      activeFloor = resolvedFloor;
      return { ok: true };
    }
    if (!child || child !== spawned || child.exitCode !== null) break;
  }
  if (child === spawned) {
    if (child.exitCode === null) stop();
    else {
      child = null;
      activeFloor = null;
    }
  }
  throw new Error(redactSecrets(`Agent Office không khởi động được. ${logTail.slice(-3).join(' | ')}`));
}

function stop() {
  lastUpAt = 0;
  if (child && child.exitCode === null) {
    const proc = child;
    child = null;
    activeFloor = null;
    if (process.platform === 'win32' && proc.pid) {
      try {
        execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } catch {
        try {
          proc.kill();
        } catch {
          // ignore if already exited
        }
      }
    } else {
      try {
        proc.kill();
      } catch {
        // ignore if already exited
      }
    }
    return { ok: true };
  }
  child = null;
  activeFloor = null;
  return { ok: false, error: 'Office không do app khởi động; tắt nó ở cửa sổ đã mở nó.' };
}

module.exports = {
  PORT,
  URL,
  DEFAULT_LOW_LAG,
  DEFAULT_FLOOR,
  entryPath,
  isUp,
  readPassword,
  redactSecrets,
  canAutoLoginFloor,
  status,
  start,
  stop,
};
