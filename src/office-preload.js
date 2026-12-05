'use strict';

/**
 * Sandboxed preload & main-world mouse/keyboard stabilizer + Low-Lag GPU Booster
 * + Agent Progress Event bridge for the embedded 3D Agent Office WebContentsView.
 *
 * Self-contained (no filesystem requires) so it runs cleanly with
 * `sandbox: true, contextIsolation: true, nodeIntegration: false`, while
 * exporting `installOfficeInputGuard` and `buildOfficeInputBootstrapScript`
 * for unit tests in Node.
 */
function installOfficeInputGuard(win, initialOptions) {
  const opts = initialOptions && typeof initialOptions === 'object' ? initialOptions : {};
  if (!win) return undefined;
  if (win.__agyOfficeInputGuardInstalled) {
    const existingApi = win.__agyOfficeInputGuardApi;
    if (existingApi && typeof opts.paused === 'boolean' && typeof existingApi.setPaused === 'function') {
      existingApi.setPaused(opts.paused);
    }
    return existingApi;
  }

  const doc = win.document;
  const ElementProto = win.Element && win.Element.prototype;
  const origRequestPointerLock =
    ElementProto && typeof ElementProto.requestPointerLock === 'function'
      ? ElementProto.requestPointerLock
      : null;

  const MIGRATION_KEY = 'agy.embeddedCamInitV1';
  const SESSION_MODE_KEY = 'agy.officeMouseMode';
  const SESSION_LOW_LAG_KEY = 'agy.officeLowLag';
  const SETTINGS_KEY = 'agent-office.settings';
  const MAX_DRAG_STEP_PX = 48;
  const FIRST_PERSON_DRAG_SCALE = 0.55;
  const MAX_LOCKED_DELTA_PX = 65;
  const LOCK_SETTLE_MS = 180;
  const LOCK_SKIP_EVENTS = 2;
  const MAX_WHEEL_DELTA_PX = 80;
  const MAX_LOOK_STEP_RAD = 0.16;
  const LOW_LAG_FRAME_MS = 22; // ~45 FPS steady pacing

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

  function readSessionLowLag() {
    try {
      const s = win.sessionStorage && win.sessionStorage.getItem(SESSION_LOW_LAG_KEY);
      return s === '1' ? true : s === '0' ? false : null;
    } catch {
      return null;
    }
  }

  function writeSessionLowLag(enabled) {
    try {
      if (win.sessionStorage) win.sessionStorage.setItem(SESSION_LOW_LAG_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore opaque origins
    }
  }

  const savedMode = readSessionMode();
  let fpsLockEnabled = savedMode ? savedMode === 'fps' : opts.mouseMode === 'fps';
  writeSessionMode(fpsLockEnabled ? 'fps' : 'drag');

  const savedLowLag = readSessionLowLag();
  let lowLagEnabled = savedLowLag !== null ? savedLowLag : opts.lowLag !== undefined ? Boolean(opts.lowLag) : true;
  writeSessionLowLag(lowLagEnabled);

  let officePaused = Boolean(opts.paused || win.__agyOfficePaused);
  let renderedFramesSinceInit = 0;

  let lockEnteredAt = 0;
  let lockSkipRemaining = 0;
  let avgLockedSpeed = 0;
  const activeScenePointerIds = new Set();
  const wrappedPlayers = typeof WeakSet === 'function' ? new WeakSet() : null;
  const agentProgressListeners = new Set();
  let lastAgentProgress = null;

  const now = () =>
    win.performance && typeof win.performance.now === 'function' ? win.performance.now() : Date.now();

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  /* ---------- Low-Lag Booster: DPR cap, WebGL context hints, Renderer tuning & rAF pause/pacing ---------- */

  const origDprDesc = Object.getOwnPropertyDescriptor(win, 'devicePixelRatio');
  function getRawDevicePixelRatio() {
    if (origDprDesc && typeof origDprDesc.get === 'function') {
      try {
        const v = Number(origDprDesc.get.call(win));
        return Number.isFinite(v) && v > 0 ? v : 1;
      } catch {
        return 1;
      }
    }
    const v = origDprDesc && 'value' in origDprDesc ? Number(origDprDesc.value) : 1;
    return Number.isFinite(v) && v > 0 ? v : 1;
  }

  try {
    Object.defineProperty(win, 'devicePixelRatio', {
      configurable: true,
      enumerable: true,
      get() {
        const raw = getRawDevicePixelRatio();
        return lowLagEnabled ? Math.min(1, raw) : raw;
      },
    });
  } catch {
    // Ignore if window.devicePixelRatio is non-configurable
  }

  const CanvasProto = win.HTMLCanvasElement && win.HTMLCanvasElement.prototype;
  const origGetContext = CanvasProto && typeof CanvasProto.getContext === 'function' ? CanvasProto.getContext : null;
  if (CanvasProto && origGetContext && !CanvasProto.__agyGetContextWrapped) {
    try {
      CanvasProto.getContext = function agyOptimizedGetContext(type, attrs) {
        if (lowLagEnabled && typeof type === 'string' && /^(?:experimental-)?webgl2?$/i.test(type)) {
          const base = attrs && typeof attrs === 'object' ? attrs : {};
          return origGetContext.call(this, type, {
            ...base,
            powerPreference: 'high-performance',
            antialias: false,
          });
        }
        return origGetContext.apply(this, arguments);
      };
      Object.defineProperty(CanvasProto, '__agyGetContextWrapped', { value: true, configurable: true });
    } catch {
      // Ignore non-writable prototype in synthetic test mocks
    }
  }

  function getOffice() {
    const o = win.__office;
    return o && typeof o === 'object' ? o : null;
  }

  function tuneOfficeRenderer(forceUpdate = false) {
    const o = getOffice();
    const renderer = o && o.renderer && typeof o.renderer === 'object' ? o.renderer : null;
    if (!renderer) return;

    if (lowLagEnabled) {
      if (typeof renderer.setPixelRatio === 'function') {
        const curRatio = typeof renderer.getPixelRatio === 'function' ? Number(renderer.getPixelRatio()) : NaN;
        if (forceUpdate || (Number.isFinite(curRatio) ? curRatio > 1 : renderer.__agyLowLagDprApplied !== true)) {
          try {
            renderer.setPixelRatio(1);
            renderer.__agyLowLagDprApplied = true;
          } catch {
            // Ignore
          }
        }
      }
      if (renderer.shadowMap && typeof renderer.shadowMap === 'object' && renderedFramesSinceInit >= 30) {
        if (renderer.shadowMap.autoUpdate !== false) {
          renderer.shadowMap.needsUpdate = true;
          renderer.shadowMap.autoUpdate = false;
        }
      }
    } else if (forceUpdate) {
      if (typeof renderer.setPixelRatio === 'function') {
        try {
          renderer.setPixelRatio(Math.min(getRawDevicePixelRatio(), 2));
          renderer.__agyLowLagDprApplied = false;
        } catch {
          // Ignore
        }
      }
      if (renderer.shadowMap && typeof renderer.shadowMap === 'object') {
        renderer.shadowMap.autoUpdate = true;
        renderer.shadowMap.needsUpdate = true;
      }
    }
  }

  const origRaf = typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame.bind(win) : null;
  const origCaf = typeof win.cancelAnimationFrame === 'function' ? win.cancelAnimationFrame.bind(win) : null;
  const setTimer = typeof win.setTimeout === 'function' ? win.setTimeout.bind(win) : null;
  const clearTimer = typeof win.clearTimeout === 'function' ? win.clearTimeout.bind(win) : null;

  const pendingRafCallbacks = new Map();
  let nextSyntheticRafId = 1000000;
  let scheduledTimerId = null;
  let scheduledNativeRafId = null;
  let lastFrameRenderedAt = 0;

  function isRenderPaused() {
    return Boolean(officePaused || (doc && doc.hidden));
  }

  function cancelScheduledFlush() {
    if (scheduledTimerId !== null && clearTimer) {
      clearTimer(scheduledTimerId);
      scheduledTimerId = null;
    }
    if (scheduledNativeRafId !== null && origCaf) {
      origCaf(scheduledNativeRafId);
      scheduledNativeRafId = null;
    }
  }

  function flushAnimationFrame(timestamp) {
    scheduledNativeRafId = null;
    if (isRenderPaused() || pendingRafCallbacks.size === 0) return;

    lastFrameRenderedAt = now();
    renderedFramesSinceInit += 1;
    tuneOfficeRenderer(false);

    const snapshot = [...pendingRafCallbacks.entries()];
    pendingRafCallbacks.clear();
    for (let i = 0; i < snapshot.length; i += 1) {
      const cb = snapshot[i][1];
      if (typeof cb === 'function') {
        try {
          cb(timestamp);
        } catch (err) {
          if (setTimer) {
            setTimer(() => {
              throw err;
            }, 0);
          }
        }
      }
    }

    if (pendingRafCallbacks.size > 0 && !isRenderPaused()) {
      scheduleAnimationFlush();
    }
  }

  function scheduleAnimationFlush() {
    if (!origRaf || pendingRafCallbacks.size === 0 || isRenderPaused()) return;
    if (scheduledTimerId !== null || scheduledNativeRafId !== null) return;

    if (!lowLagEnabled || !setTimer || lastFrameRenderedAt <= 0) {
      scheduledNativeRafId = origRaf(flushAnimationFrame);
      return;
    }

    const waitMs = LOW_LAG_FRAME_MS - (now() - lastFrameRenderedAt);
    if (waitMs <= 1.5) {
      scheduledNativeRafId = origRaf(flushAnimationFrame);
      return;
    }

    let timerFiredSync = false;
    const tid = setTimer(() => {
      timerFiredSync = true;
      scheduledTimerId = null;
      if (isRenderPaused() || pendingRafCallbacks.size === 0) return;
      scheduledNativeRafId = origRaf(flushAnimationFrame);
    }, Math.ceil(waitMs));
    if (!timerFiredSync) {
      scheduledTimerId = tid;
    }
  }

  if (origRaf) {
    try {
      win.requestAnimationFrame = function agyRegulatedRaf(callback) {
        if (typeof callback !== 'function') return 0;
        const id = ++nextSyntheticRafId;
        pendingRafCallbacks.set(id, callback);
        scheduleAnimationFlush();
        return id;
      };
      win.cancelAnimationFrame = function agyRegulatedCaf(handle) {
        if (pendingRafCallbacks.delete(handle)) {
          if (pendingRafCallbacks.size === 0) cancelScheduledFlush();
          return;
        }
        if (origCaf) origCaf(handle);
      };
    } catch {
      // Ignore if non-writable
    }
  }

  try {
    Object.defineProperty(win, '__agyOfficePaused', {
      configurable: true,
      enumerable: false,
      get() {
        return officePaused;
      },
      set(val) {
        const next = Boolean(val);
        if (officePaused === next) return;
        officePaused = next;
        if (officePaused) {
          cancelScheduledFlush();
        } else {
          scheduleAnimationFlush();
        }
      },
    });
  } catch {
    win.__agyOfficePaused = officePaused;
  }

  function setOfficeLowLag(enabled) {
    lowLagEnabled = Boolean(enabled);
    writeSessionLowLag(lowLagEnabled);
    tuneOfficeRenderer(true);
    try {
      if (typeof win.dispatchEvent === 'function' && typeof win.Event === 'function') {
        win.dispatchEvent(new win.Event('resize'));
      }
    } catch {
      // Ignore in headless/mock environments
    }
    return lowLagEnabled;
  }

  function setOfficePaused(paused) {
    const next = Boolean(paused);
    officePaused = next;
    if (next) {
      cancelScheduledFlush();
      resetOfficeInput({ exitLock: true });
    } else {
      scheduleAnimationFlush();
    }
    return officePaused;
  }

  /* ---------- Real-Time Agent Progress Event Bridge (v1.0.0) ---------- */
  function pushAgentProgress(payload) {
    if (!payload || typeof payload !== 'object') return false;
    lastAgentProgress = payload;
    const o = getOffice();
    if (o) {
      o.lastAgentProgress = payload;
      if (typeof o.onAgentProgress === 'function') {
        try {
          o.onAgentProgress(payload);
        } catch {
          // Ignore 3D scene hook errors
        }
      }
    }
    for (const cb of [...agentProgressListeners]) {
      try {
        cb(payload);
      } catch {
        // Isolate subscriber errors
      }
    }
    try {
      if (typeof win.dispatchEvent === 'function' && typeof win.CustomEvent === 'function') {
        win.dispatchEvent(new win.CustomEvent('agy:agent-progress', { detail: payload }));
      }
    } catch {
      // Ignore in mock environments
    }
    return true;
  }

  function onAgentProgress(cb) {
    if (typeof cb !== 'function') return () => {};
    agentProgressListeners.add(cb);
    return () => agentProgressListeners.delete(cb);
  }

  /* ---------- Mouse / Keyboard Stabilizer ---------- */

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
        if (doc.hidden) {
          cancelScheduledFlush();
          resetOfficeInput({ exitLock: true });
        } else {
          scheduleAnimationFlush();
        }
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
    getLowLag: () => lowLagEnabled,
    setLowLag: setOfficeLowLag,
    isPaused: () => isRenderPaused(),
    setPaused: setOfficePaused,
    resetOfficeInput,
    syncPlayerLockMode,
    pushAgentProgress,
    onAgentProgress,
    getLastAgentProgress: () => lastAgentProgress,
  };

  win.__agyOfficeInputGuardInstalled = true;
  win.__agyOfficeInputGuardApi = api;
  win.__agySetOfficeMouseMode = setMouseMode;
  win.__agySetOfficeLowLag = setOfficeLowLag;
  win.__agySetOfficePaused = setOfficePaused;
  win.__agyResetOfficeInput = resetOfficeInput;
  win.__agyPushOfficeAgentProgress = pushAgentProgress;

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('DOMContentLoaded', () => {
      const scene = doc.getElementById && doc.getElementById('scene');
      if (scene) applySceneCanvasStyles(scene);
      syncPlayerLockMode();
      tuneOfficeRenderer(true);
    });
  }

  return api;
}

function buildOfficeInputBootstrapScript(options = {}) {
  const safeMode = options && options.mouseMode === 'fps' ? 'fps' : 'drag';
  const safeLowLag = options && options.lowLag !== undefined ? Boolean(options.lowLag) : true;
  const payload = { mouseMode: safeMode, lowLag: safeLowLag };
  if (options && typeof options.paused === 'boolean') {
    payload.paused = options.paused;
  }
  return `(${installOfficeInputGuard.toString()})(window, ${JSON.stringify(payload)});`;
}

if (typeof process !== 'undefined' && process && process.type === 'renderer') {
  try {
    if (!process.isMainFrame && process.isMainFrame !== undefined) {
      // Only install in top-level frame of office WebContentsView
    } else {
      const { webFrame, ipcRenderer } = require('electron');
      const argv = Array.isArray(process.argv) ? process.argv : [];
      const modeArg = argv.find((a) => typeof a === 'string' && a.startsWith('--agy-office-mouse='));
      const lowLagArg = argv.find((a) => typeof a === 'string' && a.startsWith('--agy-office-lowlag='));
      const mouseMode = modeArg && modeArg.split('=')[1] === 'fps' ? 'fps' : 'drag';
      const lowLag = lowLagArg ? lowLagArg.split('=')[1] !== '0' : true;
      if (webFrame && typeof webFrame.executeJavaScript === 'function') {
        webFrame.executeJavaScript(buildOfficeInputBootstrapScript({ mouseMode, lowLag })).catch(() => {});
        if (ipcRenderer && typeof ipcRenderer.on === 'function') {
          const forwardProgress = (_e, payload) => {
            if (!payload || typeof payload !== 'object') return;
            const serialized = JSON.stringify(payload);
            webFrame
              .executeJavaScript(`if (window.__agyPushOfficeAgentProgress) window.__agyPushOfficeAgentProgress(${serialized});`)
              .catch(() => {});
          };
          ipcRenderer.on('office:agentProgress', forwardProgress);
          ipcRenderer.on('state:event', (_e, evt) => {
            if (!evt || typeof evt !== 'object') return;
            const t = String(evt.type || evt.event || '');
            if (t === 'task:progress' || t === 'task.progress') {
              forwardProgress(_e, evt.payload || evt);
            }
          });
        }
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
