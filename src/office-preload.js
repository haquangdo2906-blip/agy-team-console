'use strict';

/**
 * Sandboxed preload & main-world mouse/keyboard stabilizer for the embedded
 * 3D Agent Office WebContentsView.
 *
 * Self-contained (no filesystem requires) so it runs cleanly with
 * `sandbox: true, contextIsolation: true, nodeIntegration: false`, while
 * exporting `installOfficeInputGuard` and `buildOfficeInputBootstrapScript`
 * for unit tests in Node.
 */
function installOfficeInputGuard(win, initialOptions) {
  if (!win || win.__agyOfficeInputGuardInstalled) return win && win.__agyOfficeInputGuardApi;

  const opts = initialOptions && typeof initialOptions === 'object' ? initialOptions : {};
  const doc = win.document;
  const ElementProto = win.Element && win.Element.prototype;
  const origRequestPointerLock =
    ElementProto && typeof ElementProto.requestPointerLock === 'function'
      ? ElementProto.requestPointerLock
      : null;

  const MIGRATION_KEY = 'agy.embeddedCamInitV1';
  const SESSION_MODE_KEY = 'agy.officeMouseMode';
  const SETTINGS_KEY = 'agent-office.settings';
  const MAX_DRAG_STEP_PX = 48;
  const FIRST_PERSON_DRAG_SCALE = 0.55;
  const MAX_LOCKED_DELTA_PX = 65;
  const LOCK_SETTLE_MS = 180;
  const LOCK_SKIP_EVENTS = 2;
  const MAX_WHEEL_DELTA_PX = 80;
  const MAX_LOOK_STEP_RAD = 0.16;

  function readSessionMode() {
    try {
      const s = win.sessionStorage && win.sessionStorage.getItem(SESSION_MODE_KEY);
      return s === 'fps' || s === 'drag' ? s : null;
    } catch {
      return null;
    }
  }

  function writeSessionMode(mode) {
    try {
      if (win.sessionStorage) win.sessionStorage.setItem(SESSION_MODE_KEY, mode);
    } catch {
      // Ignore opaque origins
    }
  }

  const savedMode = readSessionMode();
  let fpsLockEnabled = savedMode ? savedMode === 'fps' : opts.mouseMode === 'fps';
  writeSessionMode(fpsLockEnabled ? 'fps' : 'drag');

  let lockEnteredAt = 0;
  let lockSkipRemaining = 0;
  let avgLockedSpeed = 0;
  const activeScenePointerIds = new Set();
  const wrappedPlayers = typeof WeakSet === 'function' ? new WeakSet() : null;

  const now = () =>
    win.performance && typeof win.performance.now === 'function' ? win.performance.now() : Date.now();

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  function safeSetEventMovement(ev, mx, my) {
    if (!ev || typeof ev !== 'object') return;
    try {
      Object.defineProperty(ev, 'movementX', { configurable: true, enumerable: true, value: mx });
      Object.defineProperty(ev, 'movementY', { configurable: true, enumerable: true, value: my });
    } catch {
      // Ignore non-extensible synthetic events
    }
  }

  function safeSetWheelDelta(ev, dy) {
    if (!ev || typeof ev !== 'object') return;
    try {
      Object.defineProperty(ev, 'deltaMode', { configurable: true, enumerable: true, value: 0 });
      Object.defineProperty(ev, 'deltaY', { configurable: true, enumerable: true, value: dy });
    } catch {
      // Ignore non-configurable synthetic events
    }
  }

  function migrateDefaultThirdPersonOnce() {
    if (fpsLockEnabled) return;
    try {
      const ls = win.localStorage;
      if (!ls || ls.getItem(MIGRATION_KEY) === '1') return;
      let parsed = null;
      try {
        parsed = JSON.parse(ls.getItem(SETTINGS_KEY) || 'null');
      } catch {
        parsed = null;
      }
      const next = parsed && typeof parsed === 'object' ? { ...parsed } : {};
      next.view = 'third';
      ls.setItem(SETTINGS_KEY, JSON.stringify(next));
      ls.setItem(MIGRATION_KEY, '1');
    } catch {
      // Ignore opaque origins (e.g., about:blank before navigation)
    }
  }

  function getOffice() {
    const o = win.__office;
    return o && typeof o === 'object' ? o : null;
  }

  function ensurePlayerWrapped(player) {
    if (!player || typeof player.look !== 'function') return;
    if (wrappedPlayers && wrappedPlayers.has(player)) return;
    if (player.__agyLookWrapped) return;
    const origLook = player.look;
    player.look = function stabilizedLook(dYaw, dPitch) {
      const yaw = Number.isFinite(dYaw) ? clamp(dYaw, -MAX_LOOK_STEP_RAD, MAX_LOOK_STEP_RAD) : 0;
      const pitch = Number.isFinite(dPitch) ? clamp(dPitch, -MAX_LOOK_STEP_RAD, MAX_LOOK_STEP_RAD) : 0;
      return origLook.call(this, yaw, pitch);
    };
    try {
      Object.defineProperty(player, '__agyLookWrapped', { value: true, configurable: true });
    } catch {
      // Ignore
    }
    if (wrappedPlayers) wrappedPlayers.add(player);
  }

  function getPlayer() {
    const o = getOffice();
    const p = o && o.player && typeof o.player === 'object' ? o.player : null;
    if (p) ensurePlayerWrapped(p);
    return p;
  }

  function isSceneCanvas(el) {
    return Boolean(el && typeof el === 'object' && el.id === 'scene');
  }

  function applySceneCanvasStyles(el) {
    if (!isSceneCanvas(el) || !el.style) return;
    if (el.style.touchAction !== 'none') el.style.touchAction = 'none';
    if (el.style.userSelect !== 'none') el.style.userSelect = 'none';
  }

  function releaseScenePointerCapture(pointerId) {
    if (pointerId === undefined || pointerId === null) return;
    const scene = doc && typeof doc.getElementById === 'function' ? doc.getElementById('scene') : null;
    if (scene && typeof scene.releasePointerCapture === 'function') {
      try {
        if (typeof scene.hasPointerCapture !== 'function' || scene.hasPointerCapture(pointerId)) {
          scene.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore
      }
    }
    activeScenePointerIds.delete(pointerId);
  }

  function releaseAllSceneCaptures() {
    for (const pid of [...activeScenePointerIds]) {
      releaseScenePointerCapture(pid);
    }
  }

  function resetOfficeInput(resetOpts) {
    const ro = resetOpts && typeof resetOpts === 'object' ? resetOpts : {};
    const shouldClearKeys = ro.clearKeys !== false;
    releaseAllSceneCaptures();
    const player = getPlayer();
    if (player) {
      player.drag = null;
      player.lockPending = false;
      if (shouldClearKeys) {
        if (typeof player.clearKeys === 'function') player.clearKeys();
        else if (player.keys && typeof player.keys.clear === 'function') player.keys.clear();
      }
      player.escDownAt = 0;
      player.lockOnEscUp = false;
      player.lockAfter = false;
      if (ro.exitLock && typeof player.unlock === 'function') {
        try {
          player.unlock();
        } catch {
          // Ignore
        }
      }
    }
    if (ro.exitLock && doc && doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
      try {
        doc.exitPointerLock();
      } catch {
        // Ignore
      }
    }
  }

  function stabilizedRequestPointerLock(options) {
    if (!fpsLockEnabled || !origRequestPointerLock) return undefined;
    const baseOpts = options && typeof options === 'object' ? options : {};
    try {
      const res = origRequestPointerLock.call(this, { ...baseOpts, unadjustedMovement: true });
      if (res && typeof res.catch === 'function') {
        return res.catch((err) => {
          if (err && (err.name === 'NotSupportedError' || err.name === 'TypeError')) {
            return origRequestPointerLock.call(this, options);
          }
          throw err;
        });
      }
      return res;
    } catch {
      return origRequestPointerLock.call(this, options);
    }
  }

  if (ElementProto && origRequestPointerLock) {
    try {
      Object.defineProperty(ElementProto, 'requestPointerLock', {
        configurable: true,
        enumerable: true,
        get() {
          return fpsLockEnabled ? stabilizedRequestPointerLock : undefined;
        },
      });
    } catch {
      // Ignore if Element.prototype is non-configurable
    }
  }

  function syncPlayerLockMode() {
    const office = getOffice();
    const player = getPlayer();
    if (!player) return;
    if (fpsLockEnabled) {
      player.lockFailed = false;
      player.letGo = false;
      if (player.view !== 'first' && typeof player.setView === 'function') {
        player.setView('first');
        if (office && office.settings && typeof office.settings === 'object') {
          office.settings.view = 'first';
        }
      }
    } else {
      resetOfficeInput({ exitLock: true });
      player.lockFailed = true;
      player.lockPending = false;
    }
  }

  function setMouseMode(mode) {
    fpsLockEnabled = mode === 'fps';
    writeSessionMode(fpsLockEnabled ? 'fps' : 'drag');
    syncPlayerLockMode();
    return fpsLockEnabled ? 'fps' : 'drag';
  }

  migrateDefaultThirdPersonOnce();

  win.addEventListener(
    'pointerdown',
    (e) => {
      const player = getPlayer();
      if (player && !fpsLockEnabled) {
        player.lockFailed = true;
        player.lockPending = false;
      }
      if (!isSceneCanvas(e.target)) {
        if ((!doc || !doc.pointerLockElement) && player && player.drag) {
          player.drag = null;
        }
        return;
      }
      applySceneCanvasStyles(e.target);
      if (!doc || !doc.pointerLockElement) {
        if (e.pointerType === 'mouse' && typeof e.button === 'number' && e.button !== 0 && e.button !== 2) {
          if (player) player.drag = null;
          e.stopImmediatePropagation();
          return;
        }
        if (typeof e.target.setPointerCapture === 'function' && e.pointerId !== undefined) {
          try {
            e.target.setPointerCapture(e.pointerId);
            activeScenePointerIds.add(e.pointerId);
          } catch {
            // Ignore synthetic events without active pointerId
          }
        }
      }
    },
    true
  );

  const releaseCanvasCapture = (e) => {
    if (!e || e.pointerId === undefined || e.pointerId === null) return;
    if (isSceneCanvas(e.target) && typeof e.target.releasePointerCapture === 'function') {
      try {
        if (typeof e.target.hasPointerCapture !== 'function' || e.target.hasPointerCapture(e.pointerId)) {
          e.target.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
      activeScenePointerIds.delete(e.pointerId);
      return;
    }
    releaseScenePointerCapture(e.pointerId);
  };

  win.addEventListener(
    'pointerup',
    (e) => {
      releaseCanvasCapture(e);
      if (!e || !isSceneCanvas(e.target)) {
        if (!doc || !doc.pointerLockElement) {
          const p = getPlayer();
          if (p) p.drag = null;
        }
        return;
      }
      if (e.button === 2) {
        const p = getPlayer();
        if (p && p.drag && (Number(p.drag.moved) || 0) <= 5) {
          p.drag.moved = 99;
        }
      }
      if ((!e.pointerType || e.pointerType === 'mouse') && e.buttons === 0) {
        Promise.resolve().then(() => {
          const p = getPlayer();
          if (p) p.drag = null;
        });
      } else if (e.pointerType && e.pointerType !== 'mouse' && activeScenePointerIds.size === 0) {
        Promise.resolve().then(() => {
          const p = getPlayer();
          if (p) p.drag = null;
        });
      }
    },
    true
  );

  win.addEventListener(
    'mouseup',
    (e) => {
      if ((!e || !isSceneCanvas(e.target)) && (!doc || !doc.pointerLockElement)) {
        const p = getPlayer();
        if (p) p.drag = null;
      }
    },
    true
  );

  win.addEventListener(
    'mouseout',
    (e) => {
      if (e && !e.relatedTarget && !e.toElement && (!doc || !doc.pointerLockElement)) {
        const p = getPlayer();
        if (p) p.drag = null;
      }
    },
    true
  );

  win.addEventListener(
    'pointercancel',
    (e) => {
      releaseCanvasCapture(e);
      resetOfficeInput({ exitLock: false });
    },
    true
  );

  win.addEventListener(
    'lostpointercapture',
    (e) => {
      if (e && e.pointerId !== undefined && e.pointerId !== null) {
        activeScenePointerIds.delete(e.pointerId);
      }
      if (!doc || !doc.pointerLockElement) {
        const p = getPlayer();
        if (p) p.drag = null;
      }
    },
    true
  );

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener(
      'pointerleave',
      () => {
        if (!doc.pointerLockElement) {
          const p = getPlayer();
          if (p) p.drag = null;
        }
      },
      true
    );
    doc.addEventListener(
      'contextmenu',
      (e) => {
        if (isSceneCanvas(e.target)) {
          e.preventDefault();
        } else {
          resetOfficeInput({ exitLock: false, clearKeys: false });
        }
      },
      true
    );

    doc.addEventListener(
      'pointerlockchange',
      () => {
        if (doc.pointerLockElement) {
          if (!fpsLockEnabled) {
            resetOfficeInput({ exitLock: true });
            return;
          }
          lockEnteredAt = now();
          lockSkipRemaining = LOCK_SKIP_EVENTS;
          avgLockedSpeed = 0;
          const p = getPlayer();
          if (p) {
            p.drag = null;
            p.settleUntil = lockEnteredAt + LOCK_SETTLE_MS;
          }
        } else {
          lockSkipRemaining = 0;
          avgLockedSpeed = 0;
          const p = getPlayer();
          if (p) p.drag = null;
        }
      },
      true
    );

    doc.addEventListener(
      'visibilitychange',
      () => {
        if (doc.hidden) resetOfficeInput({ exitLock: true });
      },
      true
    );
  }

  win.addEventListener(
    'pointermove',
    (e) => {
      const player = getPlayer();
      const locked = Boolean(doc && doc.pointerLockElement);

      if (locked) {
        if (!fpsLockEnabled) {
          safeSetEventMovement(e, 0, 0);
          resetOfficeInput({ exitLock: true });
          return;
        }
        const mx = Number(e.movementX) || 0;
        const my = Number(e.movementY) || 0;
        const mag = Math.hypot(mx, my);
        const elapsed = now() - lockEnteredAt;

        if (lockSkipRemaining > 0) {
          lockSkipRemaining -= 1;
          safeSetEventMovement(e, 0, 0);
          return;
        }
        if (elapsed < LOCK_SETTLE_MS && mag > 20) {
          safeSetEventMovement(e, 0, 0);
          return;
        }
        if ((Math.abs(mx) > 90 || Math.abs(my) > 90) && mag > Math.max(45, avgLockedSpeed * 5.5)) {
          safeSetEventMovement(e, 0, 0);
          return;
        }
        const clampedMx = clamp(mx, -MAX_LOCKED_DELTA_PX, MAX_LOCKED_DELTA_PX);
        const clampedMy = clamp(my, -MAX_LOCKED_DELTA_PX, MAX_LOCKED_DELTA_PX);
        avgLockedSpeed = avgLockedSpeed * 0.8 + Math.hypot(clampedMx, clampedMy) * 0.2;
        if (clampedMx !== mx || clampedMy !== my) {
          safeSetEventMovement(e, clampedMx, clampedMy);
        }
        return;
      }

      const isMouse = !e.pointerType || e.pointerType === 'mouse';
      if (player && player.drag && isMouse && typeof e.buttons === 'number' && e.buttons === 0) {
        player.drag = null;
      }

      if (player && player.drag && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
        const rawDx = e.clientX - player.drag.x;
        const rawDy = e.clientY - player.drag.y;
        const clampedDx = clamp(rawDx, -MAX_DRAG_STEP_PX, MAX_DRAG_STEP_PX);
        const clampedDy = clamp(rawDy, -MAX_DRAG_STEP_PX, MAX_DRAG_STEP_PX);
        const totalMoved = (Number(player.drag.moved) || 0) + Math.abs(rawDx) + Math.abs(rawDy);

        if (player.view === 'first' && totalMoved > 6) {
          const effDx = clampedDx * FIRST_PERSON_DRAG_SCALE;
          const effDy = clampedDy * FIRST_PERSON_DRAG_SCALE;
          const extraMoved = Math.max(0, Math.abs(rawDx) - Math.abs(effDx)) + Math.max(0, Math.abs(rawDy) - Math.abs(effDy));
          player.drag.x = e.clientX - effDx;
          player.drag.y = e.clientY - effDy;
          player.drag.moved = (Number(player.drag.moved) || 0) + extraMoved;
        } else if (clampedDx !== rawDx || clampedDy !== rawDy) {
          player.drag.x = e.clientX - clampedDx;
          player.drag.y = e.clientY - clampedDy;
        }
      }

      const rawMx = Number(e.movementX) || 0;
      const rawMy = Number(e.movementY) || 0;
      if (Math.abs(rawMx) > 36 || Math.abs(rawMy) > 36) {
        safeSetEventMovement(e, clamp(rawMx, -36, 36), clamp(rawMy, -36, 36));
      }
    },
    true
  );

  win.addEventListener(
    'wheel',
    (e) => {
      if (!isSceneCanvas(e.target)) return;
      const mode = Number(e.deltaMode) || 0;
      const raw = (Number(e.deltaY) || 0) * (mode === 1 ? 16 : mode === 2 ? 100 : 1);
      const clamped = clamp(raw, -MAX_WHEEL_DELTA_PX, MAX_WHEEL_DELTA_PX);
      if (clamped !== e.deltaY || mode !== 0) {
        safeSetWheelDelta(e, clamped);
      }
    },
    { capture: true, passive: false }
  );

  win.addEventListener('blur', () => resetOfficeInput({ exitLock: false }), true);
  win.addEventListener('resize', () => resetOfficeInput({ exitLock: false, clearKeys: false }), true);
  win.addEventListener(
    'focus',
    () => {
      if (!doc || !doc.pointerLockElement) {
        const p = getPlayer();
        if (p) p.drag = null;
      }
    },
    true
  );
  win.addEventListener(
    'keydown',
    (e) => {
      if (e && (e.key === 'Alt' || e.key === 'Meta')) {
        resetOfficeInput({ exitLock: false });
      }
    },
    true
  );

  const api = {
    getMouseMode: () => (fpsLockEnabled ? 'fps' : 'drag'),
    setMouseMode,
    resetOfficeInput,
    syncPlayerLockMode,
  };

  win.__agyOfficeInputGuardInstalled = true;
  win.__agyOfficeInputGuardApi = api;
  win.__agySetOfficeMouseMode = setMouseMode;
  win.__agyResetOfficeInput = resetOfficeInput;

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('DOMContentLoaded', () => {
      const scene = doc.getElementById && doc.getElementById('scene');
      if (scene) applySceneCanvasStyles(scene);
      syncPlayerLockMode();
    });
  }

  return api;
}

function buildOfficeInputBootstrapScript(options = {}) {
  const safeMode = options && options.mouseMode === 'fps' ? 'fps' : 'drag';
  return `(${installOfficeInputGuard.toString()})(window, ${JSON.stringify({ mouseMode: safeMode })});`;
}

if (typeof process !== 'undefined' && process && process.type === 'renderer') {
  try {
    if (!process.isMainFrame && process.isMainFrame !== undefined) {
      // Only install in top-level frame of office WebContentsView
    } else {
      const { webFrame } = require('electron');
      const argv = Array.isArray(process.argv) ? process.argv : [];
      const modeArg = argv.find((a) => typeof a === 'string' && a.startsWith('--agy-office-mouse='));
      const mouseMode = modeArg && modeArg.split('=')[1] === 'fps' ? 'fps' : 'drag';
      if (webFrame && typeof webFrame.executeJavaScript === 'function') {
        webFrame.executeJavaScript(buildOfficeInputBootstrapScript({ mouseMode })).catch(() => {});
      }
    }
  } catch {
    // Never fail preload initialization
  }
}

if (typeof module !== 'undefined' && module && module.exports) {
  module.exports = {
    installOfficeInputGuard,
    buildOfficeInputBootstrapScript,
  };
}
