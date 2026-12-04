'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const sysStatus = require('./status');

const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const INSTALL_DIR = path.join(LOCALAPPDATA, 'agent-office');
const PORT = 4600;
const URL = `http://localhost:${PORT}`;
const DEMO_FLOOR = path.join(os.homedir(), '.gemini', 'antigravity', 'scratch', 'multiagent-codex-demo', 'repo');
const DEFAULT_FLOOR = fs.existsSync(DEMO_FLOOR) ? DEMO_FLOOR : os.homedir();

let child = null;
let logTail = [];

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
  try {
    const r = await fetch(`${URL}/api/login`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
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
  return {
    installed: Boolean(e),
    version: e ? e.tag : null,
    running: await isUp(),
    startedByApp: Boolean(child && child.exitCode === null),
    url: URL,
    floor,
    hasPassword: Boolean(readPassword(floor)),
    log: logTail.slice(-12),
  };
}

async function start(floor, agent = 'codex') {
  if (await isUp()) return { ok: true, already: true };
  const e = entryPath();
  if (!e) throw new Error('Agent Office chưa được cài (chạy install.ps1).');
  if (!fs.existsSync(floor)) throw new Error('Thư mục floor không tồn tại.');
  excludeFromGit(floor);
  logTail = [];
  const childEnv = { ...process.env, AGENT_OFFICE_NO_OPEN: '1' };
  if (!childEnv.GH_TOKEN) {
    const gitCred = await sysStatus.readGitCredentialGithub();
    if (gitCred && gitCred.password) childEnv.GH_TOKEN = gitCred.password;
  }
  // Real Node, not Electron's binary: the office's node-pty is built for Node's ABI.
  child = spawn('node.exe', [e.entry, floor, '--no-open', '--agent', agent, '--port', String(PORT)], {
    cwd: floor,
    windowsHide: true,
    env: childEnv,
  });
  const onData = (d) => {
    String(d)
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .forEach((l) => logTail.push(/password|key=/i.test(l) ? l.replace(/(password:\s*)\S+/i, '$1••••').replace(/key=[^\s&#]+/i, 'key=••••') : l));
    logTail = logTail.slice(-50);
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('exit', (code) => logTail.push(`(agent-office thoát, mã ${code})`));
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await isUp()) return { ok: true };
    if (child.exitCode !== null) break;
  }
  throw new Error(`Agent Office không khởi động được. ${logTail.slice(-3).join(' | ')}`);
}

function stop() {
  if (child && child.exitCode === null) {
    child.kill();
    child = null;
    return { ok: true };
  }
  return { ok: false, error: 'Office không do app khởi động; tắt nó ở cửa sổ đã mở nó.' };
}

module.exports = { PORT, URL, DEFAULT_FLOOR, entryPath, isUp, readPassword, status, start, stop };
