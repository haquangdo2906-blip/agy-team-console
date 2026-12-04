'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { collectLiveAgents } = require('../overlay/agent-feed');

const SHORTCUT = 'CommandOrControl+Shift+O';

function createOverlayController({ getElectron, getWatchDirs, onStateChange } = {}) {
  let overlayWin = null;
  let enabled = false;
  let visible = true;
  let lastAgentCount = 0;
  let pollTimer = null;
  let displayListenerAttached = false;
  const watchers = [];

  function electronApi() {
    return typeof getElectron === 'function' ? getElectron() : require('electron');
  }

  function emitChange() {
    if (typeof onStateChange === 'function') {
      try {
        onStateChange(status());
      } catch {
        // ignore
      }
    }
  }

  function closeWatchers() {
    while (watchers.length) {
      const w = watchers.pop();
      try {
        w.close();
      } catch {
        // ignore
      }
    }
  }

  function setupRepoWatchers() {
    closeWatchers();
    const rawDirs = typeof getWatchDirs === 'function' ? getWatchDirs() : [];
    const seen = new Set();
    let debounce = null;
    let lastFile = '';

    for (const raw of Array.isArray(rawDirs) ? rawDirs : []) {
      if (!raw || typeof raw !== 'string') continue;
      let resolved;
      try {
        resolved = path.resolve(raw);
      } catch {
        continue;
      }
      const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (seen.has(key) || path.dirname(resolved) === resolved) continue;
      if (!fs.existsSync(resolved)) continue;
      try {
        if (!fs.statSync(resolved).isDirectory()) continue;
      } catch {
        continue;
      }
      seen.add(key);
      try {
        const w = fs.watch(resolved, { recursive: true }, (_evt, filename) => {
          if (!filename) return;
          const base = path.basename(String(filename));
          if (!base || base.endsWith('.tmp') || base.endsWith('.db-wal') || base.endsWith('.db-shm')) return;
          lastFile = base;
          clearTimeout(debounce);
          debounce = setTimeout(() => {
            if (overlayWin && !overlayWin.isDestroyed()) {
              overlayWin.webContents.send('overlay:repo-change', { file: lastFile, at: Date.now() });
            }
          }, 180);
        });
        watchers.push(w);
      } catch {
        // ignore unsupported recursive watch
      }
    }
  }

  function pushSnapshot() {
    if (!overlayWin || overlayWin.isDestroyed()) return;
    try {
      const snap = collectLiveAgents();
      lastAgentCount = Array.isArray(snap.agents) ? snap.agents.length : 0;
      overlayWin.webContents.send('overlay:snapshot', snap);
    } catch {
      // ignore transient read lock
    }
  }

  function syncBounds() {
    if (!overlayWin || overlayWin.isDestroyed()) return;
    const { screen } = electronApi();
    if (!screen || typeof screen.getPrimaryDisplay !== 'function') return;
    const d = screen.getPrimaryDisplay();
    const b = (d && (d.workArea || d.bounds)) || { x: 0, y: 0, width: 1440, height: 900 };
    overlayWin.setBounds(b);
  }

  function registerToggleShortcut() {
    const { globalShortcut } = electronApi();
    if (!globalShortcut || typeof globalShortcut.register !== 'function') return;
    try {
      if (!globalShortcut.isRegistered(SHORTCUT)) {
        globalShortcut.register(SHORTCUT, () => {
          if (!enabled || !overlayWin || overlayWin.isDestroyed()) return;
          visible = !visible;
          overlayWin.webContents.send('overlay:visibility', visible);
          emitChange();
        });
      }
    } catch {
      // ignore shortcut contention
    }
  }

  function unregisterToggleShortcut() {
    const { globalShortcut } = electronApi();
    if (!globalShortcut || typeof globalShortcut.unregister !== 'function') return;
    try {
      if (globalShortcut.isRegistered(SHORTCUT)) {
        globalShortcut.unregister(SHORTCUT);
      }
    } catch {
      // ignore
    }
  }

  function start() {
    if (enabled && overlayWin && !overlayWin.isDestroyed()) {
      if (!visible) {
        visible = true;
        overlayWin.webContents.send('overlay:visibility', true);
      }
      pushSnapshot();
      emitChange();
      return status();
    }

    const { BrowserWindow, screen } = electronApi();
    const d = screen.getPrimaryDisplay();
    const bounds = (d && (d.workArea || d.bounds)) || { x: 0, y: 0, width: 1440, height: 900 };
    const overlayDir = path.join(__dirname, '..', 'overlay');

    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(overlayDir, 'overlay-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => {
      e.preventDefault();
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setIgnoreMouseEvents(true, { forward: true });
    win.on('closed', () => {
      if (overlayWin === win) {
        overlayWin = null;
        enabled = false;
        clearInterval(pollTimer);
        pollTimer = null;
        closeWatchers();
        unregisterToggleShortcut();
        emitChange();
      }
    });

    if (!displayListenerAttached && screen && typeof screen.on === 'function') {
      displayListenerAttached = true;
      screen.on('display-metrics-changed', syncBounds);
    }

    overlayWin = win;
    enabled = true;
    visible = true;

    win.webContents.once('did-finish-load', () => {
      if (!overlayWin || overlayWin.isDestroyed()) return;
      pushSnapshot();
      clearInterval(pollTimer);
      pollTimer = setInterval(pushSnapshot, 1100);
    });
    win.loadFile(path.join(overlayDir, 'overlay.html'));

    setupRepoWatchers();
    registerToggleShortcut();
    emitChange();
    return status();
  }

  function stop() {
    enabled = false;
    visible = false;
    clearInterval(pollTimer);
    pollTimer = null;
    closeWatchers();
    unregisterToggleShortcut();
    if (overlayWin && !overlayWin.isDestroyed()) {
      const w = overlayWin;
      overlayWin = null;
      try {
        w.destroy();
      } catch {
        // ignore
      }
    } else {
      overlayWin = null;
    }
    emitChange();
    return status();
  }

  function toggle(forceEnable) {
    const next = typeof forceEnable === 'boolean' ? forceEnable : !enabled;
    return next ? start() : stop();
  }

  function reload() {
    if (overlayWin && !overlayWin.isDestroyed()) {
      overlayWin.webContents.reloadIgnoringCache();
      overlayWin.webContents.once('did-finish-load', () => {
        pushSnapshot();
        overlayWin.webContents.send('overlay:visibility', visible);
      });
    }
  }

  function status() {
    const active = Boolean(enabled && overlayWin && !overlayWin.isDestroyed());
    return {
      ok: true,
      enabled: active,
      visible: active && visible,
      agentCount: active ? lastAgentCount : 0,
      shortcut: 'Ctrl+Shift+O',
    };
  }

  return { start, stop, toggle, reload, refreshWatchers: setupRepoWatchers, status };
}

module.exports = { createOverlayController };
