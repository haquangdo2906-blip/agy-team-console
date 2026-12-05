(function (root) {
  'use strict';

  const AGY = (root.AGY = root.AGY || {});
  const i18n = AGY.i18n || (typeof require === 'function' ? require('../i18n/messages') : {});
  const store = AGY.store || (typeof require === 'function' ? require('../state/store') : {});

  const { $, setBtnContent, toast, getBridgeFn, callBridge } = store;

  function stopOfficePoll() {
    const S = store.state;
    clearTimeout(S.timers.officePoll);
    S.timers.officePoll = null;
  }

  function scheduleOfficePoll() {
    const S = store.state;
    stopOfficePoll();
    if (S.view !== 'office') return;
    S.timers.officePoll = setTimeout(async () => {
      if (S.view !== 'office') return;
      try {
        await enterOffice({ fromPoll: true });
      } catch {
        // ignore transient office poll error
      }
    }, 5000);
  }

  function syncOfficeMouseBtn() {
    const S = store.state;
    const btn = $('#office-mouse-btn');
    if (!btn) return;
    const mode = (S.office && S.office.mouseMode) === 'fps' ? 'fps' : 'drag';
    setBtnContent(
      btn,
      'cursor',
      mode === 'fps'
        ? i18n.tx(S.lang, 'Chuột: Khóa tâm FPS', 'Chuột: Khóa tâm (FPS)')
        : i18n.tx(S.lang, 'Chuột: Kéo xoay mượt', 'Chuột: Kéo thả ổn định')
    );
  }

  function syncOfficeLowLagBtn() {
    const S = store.state;
    const btn = $('#office-lowlag-btn');
    if (!btn) return;
    const lowLag = S.office && typeof S.office.lowLag === 'boolean' ? S.office.lowLag : S.officeLowLag;
    S.officeLowLag = Boolean(lowLag);
    btn.classList.toggle('overlay-on', S.officeLowLag);
    btn.classList.toggle('ghost', !S.officeLowLag);
    setBtnContent(btn, 'bolt', S.officeLowLag ? 'Giảm lag: Bật' : 'Giảm lag: Tắt');
  }

  function placeOffice() {
    const showFn = getBridgeFn('officeShow');
    if (!showFn) return;
    const host = $('#office-host');
    if (!host) return;
    const r = host.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) showFn({ x: r.left, y: r.top, width: r.width, height: r.height });
  }

  function updateOfficeStateBadge() {
    const S = store.state;
    const st = S.office;
    const state = $('#office-state');
    if (!state || !st) return;
    const activeAgents = Number(st.activeAgents) || 0;
    const agentSuffix = activeAgents > 0
      ? st.running
        ? ` · ${activeAgents} ${i18n.tx(S.lang, 'agent đang làm', 'agent hoạt động')}`
        : ` (${activeAgents} chờ)`
      : '';
    state.textContent = !st.installed
      ? i18n.tx(S.lang, 'chưa cài Office', 'chưa cài')
      : st.running
      ? `${i18n.tx(S.lang, 'đang lên đèn', 'đang chạy')} · ${st.version}${agentSuffix}`
      : `${i18n.tx(S.lang, 'đang tắt', 'đang dừng')} · ${st.version}${agentSuffix}`;
    state.classList.toggle('ok', Boolean(st.running));
  }

  async function enterOffice({ fromPoll = false } = {}) {
    const S = store.state;
    if (S.view !== 'office') {
      stopOfficePoll();
      return;
    }
    const statusFn = getBridgeFn('officeStatus');
    if (!statusFn) return;
    const st = await statusFn();
    if (S.view !== 'office') {
      stopOfficePoll();
      return;
    }
    if (typeof st.lowLag === 'boolean') S.officeLowLag = st.lowLag;
    S.office = st;
    $('#office-floor').textContent = `floor: ${st.floor}`;
    $('#office-floor').title = st.floor;
    updateOfficeStateBadge();
    setBtnContent(
      '#office-toggle',
      st.running ? 'close' : 'play',
      st.running
        ? st.startedByApp
          ? i18n.tx(S.lang, 'Tắt văn phòng', 'Dừng văn phòng')
          : i18n.tx(S.lang, 'Đang chạy ngoài', 'Chạy ngoài app')
        : 'Bật văn phòng'
    );
    $('#office-toggle').disabled = !st.installed || (st.running && !st.startedByApp);
    ['#office-reload', '#office-ext'].forEach((s) => ($(s).disabled = !st.running));
    $('#office-pw').disabled = !st.hasPassword;
    $('#office-log').textContent = (st.log || []).join('\n');
    $('#office-empty').hidden = st.running;
    syncOfficeMouseBtn();
    syncOfficeLowLagBtn();
    if (AGY.topbar) AGY.topbar.renderTopbarState();
    if (!fromPoll) {
      if (st.running && S.view === 'office' && $('#drawer-backdrop').hidden && $('#theme-pop').hidden) placeOffice();
      else {
        const hideFn = getBridgeFn('officeHide');
        if (hideFn) hideFn();
      }
    }
    scheduleOfficePoll();
  }

  async function toggleOffice() {
    const S = store.state;
    const btn = $('#office-toggle');
    btn.disabled = true;
    try {
      if (S.office && S.office.running) {
        const r = await callBridge('officeStop');
        if (!r.ok) toast(r.error);
      } else {
        setBtnContent(btn, 'refresh', i18n.tx(S.lang, 'Đang lên đèn...', 'Đang khởi động...'));
        await callBridge('officeStart');
        toast(i18n.tx(S.lang, 'Văn phòng 3D đã lên sóng!', 'Đã bật văn phòng 3D'));
      }
    } catch (e) {
      toast(e.message);
    }
    await enterOffice();
  }

  async function toggleOfficeLowLag() {
    const S = store.state;
    const btn = $('#office-lowlag-btn');
    const current = S.office && typeof S.office.lowLag === 'boolean' ? S.office.lowLag : S.officeLowLag;
    const next = !current;
    if (btn) btn.disabled = true;
    try {
      const fn = getBridgeFn('officeSetLowLag');
      if (fn) {
        const r = await fn(next);
        const resolved = r && typeof r.lowLag === 'boolean' ? r.lowLag : next;
        S.officeLowLag = resolved;
        if (S.office) S.office.lowLag = resolved;
      } else {
        S.officeLowLag = next;
        if (S.office) S.office.lowLag = next;
      }
      try {
        localStorage.setItem('agy_office_lowlag', S.officeLowLag ? '1' : '0');
      } catch {
        // ignore
      }
      syncOfficeLowLagBtn();
      toast(
        S.officeLowLag
          ? i18n.tx(S.lang, 'Đã bật Giảm lag Văn phòng 3D (DPI 1x, ~45 FPS, tự nghỉ GPU khi chuyển tab).', 'Đã bật chế độ giảm lag GPU cho Văn phòng 3D.')
          : i18n.tx(S.lang, 'Đã tắt giới hạn Giảm lag — chạy tối đa độ phân giải gốc.', 'Đã tắt chế độ giảm lag GPU.')
      );
    } catch (e) {
      toast(e.message || 'Không đổi được chế độ Giảm lag');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function toggleOfficeMouseMode() {
    const S = store.state;
    const fn = getBridgeFn('officeSetMouseMode');
    if (!fn) return;
    const cur = (S.office && S.office.mouseMode) === 'fps' ? 'fps' : 'drag';
    const next = cur === 'fps' ? 'drag' : 'fps';
    try {
      const r = await fn(next);
      if (!S.office) S.office = {};
      S.office.mouseMode = (r && r.mouseMode) || next;
      syncOfficeMouseBtn();
      toast(
        S.office.mouseMode === 'drag'
          ? i18n.tx(S.lang, 'Đã bật chế độ Kéo xoay mượt (chống quay vòng & chống trượt chuột).', 'Đã chuyển sang chế độ kéo thả ổn định.')
          : i18n.tx(S.lang, 'Đã bật chế độ Khóa tâm FPS (bấm Esc để nhả chuột).', 'Đã chuyển sang chế độ khóa tâm FPS.')
      );
    } catch (e) {
      toast(e.message);
    }
  }

  function initOfficeControls() {
    const S = store.state;
    const toggleBtn = $('#office-toggle');
    if (toggleBtn) toggleBtn.addEventListener('click', toggleOffice);
    const lowlagBtn = $('#office-lowlag-btn');
    if (lowlagBtn) lowlagBtn.addEventListener('click', toggleOfficeLowLag);
    const mouseBtn = $('#office-mouse-btn');
    if (mouseBtn) mouseBtn.addEventListener('click', toggleOfficeMouseMode);
    const reloadBtn = $('#office-reload');
    if (reloadBtn) reloadBtn.addEventListener('click', () => callBridge('officeReload'));
    const extBtn = $('#office-ext');
    if (extBtn) extBtn.addEventListener('click', () => callBridge('officeOpenExternal'));
    const pwBtn = $('#office-pw');
    if (pwBtn) {
      pwBtn.addEventListener('click', async () =>
        toast((await callBridge('officeCopyPassword')) ? i18n.tx(S.lang, 'Đã copy pass văn phòng!', 'Đã copy mật khẩu văn phòng') : 'Chưa có mật khẩu')
      );
    }
    const floorBtn = $('#office-floor-btn');
    if (floorBtn) {
      floorBtn.addEventListener('click', async () => {
        const f = await callBridge('officeChooseFloor');
        if (f) {
          toast(i18n.tx(S.lang, 'Đã đổi floor. Tắt rồi bật lại văn phòng để nhận diện.', 'Đã đổi floor. Khởi động lại văn phòng để áp dụng.'));
          enterOffice();
        }
      });
    }
  }

  const api = {
    stopOfficePoll,
    scheduleOfficePoll,
    syncOfficeMouseBtn,
    syncOfficeLowLagBtn,
    updateOfficeStateBadge,
    placeOffice,
    enterOffice,
    toggleOffice,
    toggleOfficeLowLag,
    toggleOfficeMouseMode,
    initOfficeControls,
  };

  AGY.officeView = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
