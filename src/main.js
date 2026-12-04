'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, WebContentsView, ipcMain, dialog, clipboard, shell } = require('electron');

const status = require('./lib/status');
const store = require('./lib/store');
const prompt = require('./lib/prompt');
const swarm = require('./lib/swarm');
const ag = require('./lib/antigravity');
const accounts = require('./lib/accounts');
const office = require('./lib/office');

let mainWin = null;
let officeView = null;

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}
function loadSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
  } catch {
    return {};
  }
}
function saveSettings(patch) {
  const s = { ...loadSettings(), ...patch };
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 2), 'utf8');
  return s;
}
function officeFloor() {
  const f = loadSettings().officeFloor;
  return f && fs.existsSync(f) ? f : office.DEFAULT_FLOOR;
}

/** Embeds the office as a WebContentsView (the office sends X-Frame-Options: DENY, so no iframe). */
function ensureOfficeView() {
  if (officeView) return officeView;
  officeView = new WebContentsView({
    webPreferences: { partition: 'persist:agent-office', contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  officeView.setBackgroundColor('#0e0f12');
  officeView.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  officeView.webContents.on('did-finish-load', () => autoLogin());
  return officeView;
}

/** On the office's sign-in page, sign in with the floor's shared password (same-origin fetch, cookie kept in the partition). */
async function autoLogin() {
  if (!officeView) return;
  const wc = officeView.webContents;
  const url = wc.getURL();
  if (!url.startsWith(office.URL)) return;
  const pw = office.readPassword(officeFloor());
  if (!pw) return;
  try {
    const me = await wc.executeJavaScript("fetch('/api/whoami').then(r => r.ok).catch(() => false)");
    if (me) return;
    const ok = await wc.executeJavaScript(
      `fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: ${JSON.stringify(pw)} }) }).then(r => r.ok).catch(() => false)`
    );
    if (ok) wc.loadURL(office.URL);
  } catch {
    // leave the sign-in page for the user
  }
}

function showOffice(bounds) {
  const v = ensureOfficeView();
  if (!mainWin.contentView.children.includes(v)) mainWin.contentView.addChildView(v);
  v.setBounds({ x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) });
  const cur = v.webContents.getURL();
  if (!cur || !cur.startsWith(office.URL)) v.webContents.loadURL(office.URL);
  return true;
}

function hideOffice() {
  if (officeView && mainWin && mainWin.contentView.children.includes(officeView)) mainWin.contentView.removeChildView(officeView);
  return true;
}

const SELFTEST = process.argv.includes('--selftest');
const SELFTEST_OUT = process.env.AGY_TEAM_SELFTEST_OUT || path.join(app.getPath('temp'), 'agy-team-selftest');

function gptConnected(byom) {
  return Boolean(byom && byom.ok && byom.accounts.some((a) => a.status === 'connected' && a.active !== false));
}

function registerIpc() {
  ipcMain.handle('status:all', () => status.getAllStatus());

  ipcMain.handle('models:load', async (_e, opts = {}) => {
    const m = store.loadModels();
    const byom = opts.byom || (await status.getByomAccounts());
    const available = store.availableModels(m.models, { gptConnected: gptConnected(byom) });
    return { ...m, available };
  });
  ipcMain.handle('models:refreshPrompt', () => prompt.buildRefreshModelsPrompt(store.FILES.models));
  ipcMain.handle('models:refreshLive', async () => {
    const p = await status.refreshModelsLive(store.FILES.models);
    return { ok: true, count: p.models.length, capturedAt: p.capturedAt };
  });

  ipcMain.handle('tasks:list', () => store.loadTasks());
  ipcMain.handle('tasks:save', (_e, t) => store.upsertTask(t));
  ipcMain.handle('tasks:delete', (_e, id) => store.deleteTask(id));
  ipcMain.handle('tasks:validate', async (_e, t) => {
    const m = store.loadModels();
    const byom = await status.getByomAccounts();
    const ids = new Set(store.availableModels(m.models, { gptConnected: gptConnected(byom) }).map((x) => x.id));
    return store.validateTask(store.normalizeTask(t), ids);
  });
  ipcMain.handle('tasks:prompt', (_e, t) => prompt.buildTaskPrompt(store.normalizeTask(t), store.FILES.models));
  ipcMain.handle('project:choose', async (_e, current) => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'], defaultPath: current || undefined });
    return r.canceled ? null : r.filePaths[0] || null;
  });

  ipcMain.handle('clipboard:write', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('ag:info', async () => {
    const info = ag.getLsInfo();
    if (!info.available) return { ...info, connected: false };
    const p = await ag.ping();
    return { ...info, connected: p.ok, error: p.error || null };
  });
  ipcMain.handle('ag:create', (_e, args) => ag.createConversation(args));
  ipcMain.handle('ag:runState', (_e, id) => ag.getRunState(id));

  ipcMain.handle('swarm:board', (_e, convId, since) => swarm.readBoard(swarm.DEFAULT_BRAIN_ROOT, convId, since || 0));
  ipcMain.handle('swarm:members', (_e, convId) => swarm.readMembers(swarm.DEFAULT_BRAIN_ROOT, convId));
  ipcMain.handle('swarm:sessions', () => swarm.listSwarmSessions());

  ipcMain.handle('acct:loginChatGPT', () => accounts.loginChatGPT());
  ipcMain.handle('acct:loginCodex', () => accounts.loginCodex());
  ipcMain.handle('acct:openAntigravity', () => accounts.openAntigravity());
  ipcMain.handle('acct:chatgptAction', (_e, action, id) => accounts.chatgptAction(action, id));
  ipcMain.handle('acct:addProvider', (_e, args) => accounts.addApiProvider(args));
  ipcMain.handle('acct:presets', () => accounts.PRESETS);
  ipcMain.handle('acct:loginGitHub', () => accounts.loginGitHub());
  ipcMain.handle('acct:surfaceLogin', (_e, provider, surface, info) => accounts.surfaceLogin(provider, surface, info));

  ipcMain.handle('office:status', () => office.status(officeFloor()));
  ipcMain.handle('office:start', async () => {
    const r = await office.start(officeFloor(), loadSettings().officeAgent || 'codex');
    if (officeView) officeView.webContents.loadURL(office.URL);
    return r;
  });
  ipcMain.handle('office:stop', () => office.stop());
  ipcMain.handle('office:show', (_e, bounds) => showOffice(bounds));
  ipcMain.handle('office:hide', () => hideOffice());
  ipcMain.handle('office:reload', () => {
    if (officeView) officeView.webContents.loadURL(office.URL);
    return true;
  });
  ipcMain.handle('office:openExternal', () => shell.openExternal(office.URL));
  ipcMain.handle('office:copyPassword', () => {
    const pw = office.readPassword(officeFloor());
    if (pw) clipboard.writeText(pw);
    return Boolean(pw);
  });
  ipcMain.handle('office:chooseFloor', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'], defaultPath: officeFloor() });
    if (r.canceled || !r.filePaths[0]) return null;
    saveSettings({ officeFloor: r.filePaths[0] });
    return r.filePaths[0];
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: true,
    ...(SELFTEST ? { x: 40, y: 40, skipTaskbar: true } : {}),
    backgroundColor: '#0e0f12',
    title: 'AGY Team Console',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWin = win;
  return win;
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function runSelftest(win) {
  const result = { startedAt: new Date().toISOString(), shots: [], console: [] };
  win.webContents.on('console-message', (...args) => {
    const e = args[0] && typeof args[0] === 'object' && 'message' in args[0] ? args[0] : { level: args[1], message: args[2], lineNumber: args[3], sourceId: args[4] };
    result.console.push(`[${e.level}] ${e.message} (${e.sourceId}:${e.lineNumber})`);
  });
  try {
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    fs.mkdirSync(SELFTEST_OUT, { recursive: true });
    const steps = [
      ['board', 'window.__ui.setTheme("midnight","blue"); window.__ui.view("board")', 8000],
      ['task', 'window.__ui.openFirstTask()', 2000],
      ['accounts', 'window.__ui.view("accounts")', 2500],
      ['theme', 'window.__ui.view("board"); window.__ui.setTheme("forest","violet"); window.__ui.openThemePicker(true)', 1200],
      ['office', 'window.__ui.openThemePicker(false); window.__ui.setTheme("midnight","blue"); window.__ui.view("office")', 8000],
    ];
    for (const [name, js, wait] of steps) {
      if (name === 'office') {
        if (!(await office.isUp())) {
          try {
            await office.start(officeFloor(), 'codex');
            result.officeStartedBySelftest = true;
          } catch (e) {
            result.console.push(`office start failed: ${e.message}`);
          }
        }
        // Capturing a WebGL view needs an on-screen surface: bring the window on screen for this step only.
        win.setPosition(40, 40);
      }
      const r = await win.webContents.executeJavaScript(`try { ${js}; 'ok' } catch (e) { 'ERR ' + e.message }`);
      result.console.push(`${name}: ${r}`);
      await delay(wait);
      let img;
      try {
        img = await win.webContents.capturePage();
      } catch (e) {
        result.console.push(`capture ${name} failed: ${e.message}`);
        continue;
      }
      const file = path.join(SELFTEST_OUT, `${result.shots.length + 1}-${name}.png`);
      fs.writeFileSync(file, img.toPNG());
      result.shots.push(file);
      if (name === 'office' && officeView && mainWin.contentView.children.includes(officeView)) {
        result.officeBounds = officeView.getBounds();
        result.officeUrl = officeView.webContents.getURL();
        result.officeSignedIn = await officeView.webContents.executeJavaScript("fetch('/api/whoami').then(r => r.ok).catch(() => false)");
        try {
          const inner = await officeView.webContents.capturePage();
          const innerFile = path.join(SELFTEST_OUT, `${result.shots.length}-office-view.png`);
          fs.writeFileSync(innerFile, inner.toPNG());
          result.shots.push(innerFile);
        } catch (e) {
          result.console.push(`capture office view failed: ${e.message}`);
        }
      }
    }
    result.tasks = store.loadTasks().length;
    const m = store.loadModels();
    const byom = await status.getByomAccounts();
    result.models = m.models.length;
    result.availableModels = store.availableModels(m.models, { gptConnected: gptConnected(byom) }).length;
    result.lsAvailable = ag.getLsInfo().available;
    result.ok = !result.console.some((l) => l.startsWith('[error]') || l.startsWith('[3]') || l.includes(': ERR'));
  } catch (e) {
    result.ok = false;
    result.error = e.stack || e.message;
  }
  fs.writeFileSync(path.join(SELFTEST_OUT, 'selftest.json'), JSON.stringify(result, null, 2), 'utf8');
  office.stop();
  app.exit(result.ok ? 0 : 1);
}

app.whenReady().then(() => {
  registerIpc();
  const win = createWindow();
  if (SELFTEST) runSelftest(win);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  office.stop();
  if (process.platform !== 'darwin') app.quit();
});
