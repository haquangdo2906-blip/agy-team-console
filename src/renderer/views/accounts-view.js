(function (root) {
  'use strict';

  const AGY = (root.AGY = root.AGY || {});
  const i18n = AGY.i18n || (typeof require === 'function' ? require('../i18n/messages') : {});
  const store = AGY.store || (typeof require === 'function' ? require('../state/store') : {});

  const { $, h, setChildren, setBtnContent, badge, planBadgeEl, quotaBar, toast, getBridgeFn, callBridge, writeClipboardReliable } = store;

  function updateCockpitReadyBannerChips(views) {
    const S = store.state;
    const countsHost = $('#ck-summary-counts');
    const stripHost = $('#ck-ready-strip');
    if (!countsHost || !stripHost) return;

    const totalCount = views.length;
    const filteredReady = views.filter((v) => store.passesReadyThreshold(v, S.readyMinPct));
    const verifyViews = views.filter((v) => v.readyState === 'needs_verification');

    setChildren(
      countsHost,
      h('span', { class: 'ck-stat' }, `Tất cả: ${totalCount}`),
      h('span', { class: 'ck-stat ready' }, `Sẵn sàng (${i18n.formatReadyMinLabel(S.readyMinPct)}): ${filteredReady.length}`),
      verifyViews.length > 0 ? h('span', { class: 'ck-stat verify' }, `Cần xác minh: ${verifyViews.length}`) : null
    );

    setChildren(
      stripHost,
      h(
        'span',
        { class: 'ck-ready-strip-label' },
        filteredReady.length
          ? i18n.tx(S.lang, 'Nick đạt ngưỡng:', 'Tài khoản đạt ngưỡng:')
          : views.length
          ? i18n.tx(
              S.lang,
              `Chưa có nick nào đạt ${i18n.formatReadyMinLabel(S.readyMinPct)} — chọn mốc >0% hoặc bấm Mở cửa sổ để đăng nhập.`,
              `Không có tài khoản nào đạt hạn mức ${i18n.formatReadyMinLabel(S.readyMinPct)}.`
            )
          : i18n.tx(S.lang, 'Chưa phát hiện hồ sơ tài khoản nào.', 'Chưa có tài khoản sẵn sàng.')
      ),
      ...filteredReady.map((v) =>
        h(
          'button',
          {
            type: 'button',
            class: `ck-ready-chip ${v.isReady ? '' : 'cockpit-only'}`.trim(),
            title: i18n.tx(
              S.lang,
              `Bấm để mở bảng Việc mới với nick ${v.primaryTitle} (${v.planTier || v.platformLabel} · ${v.readyQuotaPct}%)`,
              `Giao việc ngay bằng tài khoản ${v.primaryTitle} (${v.readyQuotaPct}%)`
            ),
            onclick: () => AGY.taskDrawer && AGY.taskDrawer.openTaskWithNick(v.nick.id),
          },
          h('span', { class: `dot-ready ${v.isReady ? '' : 'cockpit-only'}`.trim() }),
          h('span', { class: 'ck-ready-chip-email' }, v.primaryTitle),
          v.planTier ? planBadgeEl(v.planTier) : null,
          h('span', { class: 'rn-pct' }, `${v.readyQuotaPct}%`)
        )
      )
    );
  }

  function renderCockpitReadyBanner(views) {
    const banner = $('#ck-ready-banner');
    if (!banner) return;
    if (!$('#ck-ready-range') && AGY.taskDrawer) {
      setChildren(
        banner,
        h(
          'div',
          { class: 'ck-ready-head' },
          h('div', { id: 'ck-summary-counts', class: 'ck-summary-counts' }),
          AGY.taskDrawer.buildReadyRangeControl('ck-ready-range', 'ck-ready-range-val')
        ),
        h('div', { id: 'ck-ready-strip', class: 'ck-ready-strip' })
      );
    }
    updateCockpitReadyBannerChips(views);
  }

  async function handleActivateNick(nick, btn) {
    const S = store.state;
    if (btn) btn.disabled = true;
    try {
      const activateFn = getBridgeFn('activateNick');
      if (activateFn) {
        const r = await activateFn(nick.id);
        if (r && Array.isArray(r.nicks)) {
          store.applyNickCatalog(r);
          if (AGY.app) AGY.app.syncAllViews();
        }
        toast(
          (r && r.hint) ||
            i18n.tx(
              S.lang,
              `Đã kích hoạt "${(r && r.switchedTo) || nick.email || nick.label}" làm nick chính!`,
              `Đã chuyển sang tài khoản "${(r && r.switchedTo) || nick.email || nick.label}".`
            )
        );
        if (AGY.app) await AGY.app.refreshStatus();
      } else {
        await handleOpenNick(nick, btn);
      }
    } catch (e) {
      toast(e.message || 'Không kích hoạt được tài khoản');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleOpenNick(nick, btn) {
    const S = store.state;
    if (btn) btn.disabled = true;
    try {
      const openFn = getBridgeFn('openNick') || getBridgeFn('loginNick');
      if (!openFn) throw new Error('Chưa kết nối kênh mở cửa sổ tài khoản.');
      const r = await openFn(nick.id);
      toast(
        (r && (r.hint || r.output)) ||
          (r && r.ok !== false
            ? i18n.tx(S.lang, 'Đã mở cửa sổ ứng dụng cho tài khoản này!', 'Đã mở cửa sổ ứng dụng.')
            : 'Không mở được cửa sổ.')
      );
      if (AGY.app) {
        await AGY.app.refreshStatus();
        setTimeout(() => AGY.app.refreshStatus(), 4000);
      }
    } catch (e) {
      toast(e.message || 'Lỗi khi mở cửa sổ tài khoản');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleVerifyNickWeb(nick, btn) {
    const S = store.state;
    if (btn) btn.disabled = true;
    try {
      const verifyFn = getBridgeFn('verifyNickWeb');
      if (verifyFn) {
        const r = await verifyFn(nick.id);
        toast((r && r.hint) || i18n.tx(S.lang, 'Đã mở xác minh web trên trình duyệt.', 'Đã mở trang xác minh tài khoản.'));
        if (AGY.app) {
          await AGY.app.refreshStatus();
          setTimeout(() => AGY.app.refreshStatus(), 4500);
        }
      } else {
        await handleOpenNick(nick, btn);
      }
    } catch (e) {
      toast(e.message || 'Không mở được xác minh web');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleRefreshSingleNick(nick, btn) {
    const S = store.state;
    if (btn) btn.disabled = true;
    try {
      const refFn = getBridgeFn('refreshNickQuota');
      if (refFn) {
        const cat = await refFn(nick.id);
        if (cat && Array.isArray(cat.nicks)) store.applyNickCatalog(cat);
        if (AGY.app) await AGY.app.refreshStatus();
        if (cat && cat.refreshError) {
          toast(
            i18n.tx(
              S.lang,
              `Không quét trực tiếp được (${cat.refreshError}) — đã tải dữ liệu cache cục bộ.`,
              `Làm mới trực tiếp thất bại (${cat.refreshError}); đang hiển thị dữ liệu cache cục bộ.`
            )
          );
        } else {
          toast(i18n.tx(S.lang, 'Đã cập nhật hạn mức thật tài khoản.', 'Đã làm mới hạn mức thật tài khoản.'));
        }
      } else {
        await refreshModels();
      }
    } catch (e) {
      toast(e.message || 'Không làm mới được hạn mức');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleDeleteNick(n, btn) {
    const S = store.state;
    if (S.confirmDeleteNickId !== n.id) {
      S.confirmDeleteNickId = n.id;
      setBtnContent(btn, 'trash', 'Xoá?');
      btn.classList.add('confirming');
      clearTimeout(S.timers.deleteNickConfirm);
      S.timers.deleteNickConfirm = setTimeout(() => {
        if (S.confirmDeleteNickId === n.id) {
          S.confirmDeleteNickId = null;
          if (btn.isConnected) {
            setChildren(btn, store.iconSvg('trash'));
            btn.classList.remove('confirming');
          }
        }
      }, 3000);
      return;
    }
    S.confirmDeleteNickId = null;
    clearTimeout(S.timers.deleteNickConfirm);
    btn.disabled = true;
    try {
      const cat = await callBridge('deleteNick', n.id);
      store.applyNickCatalog(cat);
      if (AGY.app) AGY.app.syncAllViews();
      toast(`Đã xoá hồ sơ "${n.label}".`);
    } catch (e) {
      toast(e.message || 'Không xoá được hồ sơ');
    } finally {
      btn.disabled = false;
    }
  }

  function renderCockpitOverview() {
    const S = store.state;
    const allViews = S.nicks.map(store.cockpitNickView);
    renderCockpitReadyBanner(allViews);

    document.querySelectorAll('[data-ck-platform]').forEach((b) => {
      b.classList.toggle('active', b.dataset.ckPlatform === S.acctPlatform);
    });
    document.querySelectorAll('[data-ck-state]').forEach((b) => {
      b.classList.toggle('active', b.dataset.ckState === S.acctStateFilter);
    });
    const sortEl = $('#ck-sort');
    if (sortEl && sortEl.value !== S.acctSort) sortEl.value = S.acctSort;

    const q = S.acctSearch.trim().toLowerCase();
    const filtered = allViews.filter((v) => {
      if (S.acctPlatform !== 'all' && v.platformKey !== S.acctPlatform) return false;
      if (S.acctStateFilter === 'ready' && !v.canAssignTask) return false;
      if (S.acctStateFilter === 'current' && !v.isCurrent) return false;
      if (S.acctStateFilter === 'needs_verification' && v.readyState !== 'needs_verification') return false;
      if (q) {
        const hay = [
          v.email,
          v.primaryTitle,
          v.secondaryLabel,
          v.planTier,
          v.platformLabel,
          i18n.authModeReadable(v.nick.authMode, v.nick),
          v.nick.id,
          v.accountKey,
          ...v.aliasIds,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      if (S.acctSort === 'ready') {
        if (a.canAssignTask !== b.canAssignTask) return a.canAssignTask ? -1 : 1;
        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
        if (b.readyQuotaPct !== a.readyQuotaPct) return b.readyQuotaPct - a.readyQuotaPct;
        if (b.totalQuotaScore !== a.totalQuotaScore) return b.totalQuotaScore - a.totalQuotaScore;
        return a.primaryTitle.localeCompare(b.primaryTitle);
      }
      if (S.acctSort === 'recent') {
        if (b.recentEpoch !== a.recentEpoch) return b.recentEpoch - a.recentEpoch;
        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
        return b.totalQuotaScore - a.totalQuotaScore;
      }
      if (b.totalQuotaScore !== a.totalQuotaScore) return b.totalQuotaScore - a.totalQuotaScore;
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (a.canAssignTask !== b.canAssignTask) return a.canAssignTask ? -1 : 1;
      return a.primaryTitle.localeCompare(b.primaryTitle);
    });

    const grid = $('#cockpit-grid');
    if (!grid) return;

    if (!filtered.length) {
      const resetBtn = h(
        'button',
        {
          type: 'button',
          class: 'btn small',
          onclick: () => {
            S.acctSearch = '';
            S.acctPlatform = 'all';
            S.acctStateFilter = 'all';
            const sInput = $('#ck-search');
            if (sInput) sInput.value = '';
            renderCockpitOverview();
          },
        },
        i18n.tx(S.lang, 'Xoá bộ lọc tìm kiếm', 'Đặt lại bộ lọc')
      );
      setChildren(
        grid,
        h(
          'div',
          { class: 'ck-empty-grid' },
          h(
            'div',
            {},
            allViews.length
              ? i18n.tx(S.lang, 'Không có tài khoản nào khớp bộ lọc hiện tại.', 'Không tìm thấy tài khoản phù hợp.')
              : i18n.tx(S.lang, 'Chưa phát hiện hồ sơ tài khoản nào.', 'Chưa có tài khoản.')
          ),
          allViews.length ? resetBtn : null
        )
      );
      return;
    }

    const cardHandlers = {
      onActivate: handleActivateNick,
      onOpen: handleOpenNick,
      onVerifyWeb: handleVerifyNickWeb,
      onRefreshQuota: handleRefreshSingleNick,
      onAssignTask: (nickId) => AGY.taskDrawer && AGY.taskDrawer.openTaskWithNick(nickId),
      onDelete: handleDeleteNick,
    };

    setChildren(grid, ...filtered.map((v) => AGY.accountCard.renderCockpitCard(v, cardHandlers)));
  }

  function setNickFormMode(mode) {
    const S = store.state;
    const validModes = ['ag-profile', 'codex-home', 'ag-adc'];
    const m = validModes.includes(mode) ? mode : 'ag-profile';
    S.nickMode = m;
    document.querySelectorAll('.nick-mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.nickMode === m));
    const desc = $('#nf-desc');
    if (desc) desc.textContent = i18n.nickModeDesc(m, S.lang);
    const agFields = $('#nf-fields-agprofile');
    const cxFields = $('#nf-fields-codex');
    const adcFields = $('#nf-fields-adc');
    if (agFields) agFields.hidden = m !== 'ag-profile';
    if (cxFields) cxFields.hidden = m !== 'codex-home';
    if (adcFields) adcFields.hidden = m !== 'ag-adc';
  }

  function nickQuotaSummary(n) {
    const S = store.state;
    const v = store.cockpitNickView(n);
    const avail = v.availModels;
    const total = (n.models || []).length;
    const countText = `${avail.length}/${total} model`;
    if (n.loggedIn || v.cockpitReady) {
      return h(
        'div',
        { class: 'nick-quota' },
        v.planTier ? planBadgeEl(v.planTier) : null,
        h('span', {}, countText),
        quotaBar(v.readyQuotaPct),
        h('span', { class: 'mono' }, `${v.readyQuotaPct}%`)
      );
    }
    return h('div', { class: 'nick-quota' }, h('span', {}, i18n.tx(S.lang, 'Chưa đăng nhập', 'Chưa đăng nhập')));
  }

  async function ensureAndOpenSlotNick(spec, btn) {
    const S = store.state;
    if (btn) btn.disabled = true;
    try {
      let target = S.nicks.find((n) => n.id === spec.id);
      if (!target) {
        const cat = await callBridge('saveNick', spec);
        store.applyNickCatalog(cat);
        target = S.nicks.find((n) => n.id === spec.id) || spec;
      }
      const openFn = getBridgeFn('openNick') || getBridgeFn('loginNick');
      const r = openFn ? await openFn(target.id) : null;
      toast((r && r.hint) || i18n.tx(S.lang, 'Đã mở cửa sổ hồ sơ song song!', 'Đã mở cửa sổ tài khoản thứ 2.'));
      if (AGY.app) {
        await AGY.app.refreshStatus();
        setTimeout(() => AGY.app.refreshStatus(), 4500);
      }
    } catch (e) {
      toast(e.message || 'Không khởi tạo được hồ sơ thứ 2');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function renderDualAccountsSection() {
    const S = store.state;
    const summary = $('#nick-hub-summary');
    if (summary) {
      const readyCount = store.readyViewsMatchingThreshold(S.readyMinPct).length;
      setChildren(
        summary,
        badge(`${readyCount} nick đạt ngưỡng`, readyCount >= 2 ? 'ok' : readyCount ? 'warn' : 'bad'),
        badge(`${S.nicks.length} hồ sơ`, '')
      );
    }

    const dualEl = $('#dual-grid');
    if (!dualEl) return;

    const ag1 =
      S.nicks.find((n) => store.nickPlatformKey(n) === 'antigravity' && n.isCurrent) ||
      store.findNick('ag-default') || {
        id: 'ag-default',
        label: 'Antigravity #1 (Chính)',
        provider: 'antigravity',
        authMode: 'ag-default',
        loggedIn: false,
        canPin: false,
        models: [],
        availableModels: [],
      };
    const ag1View = store.cockpitNickView(ag1);
    const agProfile2 =
      S.nicks.find((n) => n.authMode === 'ag-profile' && n.id !== ag1.id && !n.cockpitAccountId) ||
      S.nicks.find((n) => n.authMode === 'ag-profile' && n.id !== ag1.id) ||
      null;
    const agAdc2 = S.nicks.find((n) => n.authMode === 'ag-adc') || null;
    const activeSlotMode = S.agSlot2Mode === 'ag-adc' ? 'ag-adc' : 'ag-profile';
    const activeAg2 = activeSlotMode === 'ag-adc' ? agAdc2 : agProfile2;
    const anyReadyAg2 = [agProfile2, agAdc2].find((n) => n && store.cockpitNickView(n).canAssignTask) || null;
    const bothAgReady = Boolean(ag1View.canAssignTask && anyReadyAg2);

    const ag1OpenBtn = h('button', { type: 'button', class: 'btn small' });
    setBtnContent(ag1OpenBtn, 'external', ag1.loggedIn ? i18n.tx(S.lang, 'Mở cửa sổ AG #1', 'Mở AG #1') : 'Đăng nhập AG #1');
    ag1OpenBtn.addEventListener('click', () => handleOpenNick(ag1, ag1OpenBtn));

    let ag2ActionArea = null;
    if (activeSlotMode === 'ag-profile') {
      const targetNick = agProfile2 || {
        id: 'ag-slot-2',
        label: 'Antigravity #2 (Song song)',
        provider: 'antigravity',
        authMode: 'ag-profile',
      };
      const openBtn = h('button', { type: 'button', class: 'btn primary small' });
      setBtnContent(
        openBtn,
        'external',
        agProfile2 && agProfile2.loggedIn
          ? i18n.tx(S.lang, 'Mở cửa sổ AG #2 (Song song)', 'Mở cửa sổ AG #2')
          : i18n.tx(S.lang, 'Tạo & Mở cửa sổ AG #2 riêng', 'Mở & Đăng nhập AG #2')
      );
      openBtn.addEventListener('click', () => ensureAndOpenSlotNick(targetNick, openBtn));
      ag2ActionArea = h(
        'div',
        { class: 'slot-inline-form' },
        h(
          'div',
          { class: 'muted small' },
          i18n.tx(
            S.lang,
            'Chạy cửa sổ Antigravity độc lập thứ 2 (--user-data-dir riêng) để đăng nhập Google Acc #2 hoặc tự bơm OAuth song song với nick chính.',
            'Khởi chạy cửa sổ Antigravity độc lập thứ 2 để đăng nhập tài khoản Google phụ.'
          )
        ),
        agProfile2 ? nickQuotaSummary(agProfile2) : null,
        h('div', { class: 'row' }, openBtn)
      );
    } else {
      const projInput = h('input', {
        class: 'mono',
        value: (agAdc2 && agAdc2.gcpProject) || '',
        placeholder: 'VD: my-gcp-project-02',
      });
      const adcBtn = h('button', { type: 'button', class: 'btn primary small' });
      setBtnContent(adcBtn, 'bolt', i18n.tx(S.lang, 'Lưu & Login Google ADC #2', 'Đăng nhập ADC #2'));
      adcBtn.addEventListener('click', async () => {
        const gcpProject = projInput.value.trim();
        if (!gcpProject || !/^[a-z0-9][a-z0-9.:_-]{1,80}$/i.test(gcpProject)) {
          toast(i18n.tx(S.lang, 'Nhập GCP Project ID hợp lệ trước.', 'GCP Project ID không hợp lệ.'));
          projInput.focus();
          return;
        }
        await ensureAndOpenSlotNick(
          {
            id: (agAdc2 && agAdc2.id) || 'ag-adc-slot-2',
            label: 'Google Cloud ADC #2',
            provider: 'antigravity',
            authMode: 'ag-adc',
            gcpProject,
          },
          adcBtn
        );
      });
      ag2ActionArea = h(
        'div',
        { class: 'slot-inline-form' },
        h('div', { class: 'muted small' }, i18n.tx(S.lang, 'Cô lập xác thực Google Cloud ADC theo GCP Project ID riêng.', 'Cô lập qua CLOUDSDK_CONFIG riêng.')),
        projInput,
        agAdc2 ? nickQuotaSummary(agAdc2) : null,
        h('div', { class: 'row' }, adcBtn)
      );
    }

    const agDualCard = h(
      'div',
      { class: 'dual-card p-gemini' },
      h(
        'div',
        { class: 'dual-card-head' },
        h('b', {}, 'Antigravity (Gemini · Claude) · 2 Cửa Sổ'),
        bothAgReady
          ? badge('2/2 sẵn sàng', 'ok')
          : ag1View.canAssignTask
          ? badge('1/2 sẵn sàng', 'warn')
          : badge(i18n.tx(S.lang, '0/2 sẵn sàng', 'chưa sẵn sàng'), 'bad')
      ),
      h(
        'div',
        { class: 'dual-slots' },
        h(
          'div',
          { class: 'dual-slot' },
          h(
            'div',
            { class: 'slot-top' },
            h('div', { class: 'slot-title' }, h('span', { class: 'slot-num' }, 'ACC #1'), h('span', {}, ag1View.primaryTitle)),
            badge(ag1View.canAssignTask ? 'Đang bật' : 'Kiểm tra', ag1View.canAssignTask ? 'ok' : 'warn')
          ),
          h('div', { class: 'muted small' }, i18n.tx(S.lang, 'Phiên Antigravity chính kết nối trực tiếp Cockpit Tools & Daemon.', 'Phiên Antigravity mặc định trên máy.')),
          h('div', { class: 'nick-meta' }, nickQuotaSummary(ag1), ag1OpenBtn)
        ),
        h(
          'div',
          { class: 'dual-slot' },
          h(
            'div',
            { class: 'slot-top' },
            h(
              'div',
              { class: 'slot-title' },
              h('span', { class: 'slot-num' }, 'ACC #2'),
              h('span', {}, activeAg2 ? store.cockpitNickView(activeAg2).primaryTitle : 'Hồ sơ Antigravity #2')
            ),
            activeAg2 && store.cockpitNickView(activeAg2).canAssignTask
              ? badge(i18n.tx(S.lang, 'Sẵn sàng song song', 'Sẵn sàng'), 'ok')
              : badge(i18n.tx(S.lang, 'Chọn chế độ bên dưới', 'Chưa cấu hình'), 'warn')
          ),
          h(
            'div',
            { class: 'slot-subtabs' },
            [
              ['ag-profile', i18n.tx(S.lang, 'Cửa sổ AG #2 riêng', 'Cửa sổ AG #2')],
              ['ag-adc', 'Google Cloud ADC #2'],
            ].map(([mKey, mLbl]) =>
              h(
                'button',
                {
                  type: 'button',
                  class: `slot-tab ${activeSlotMode === mKey ? 'active' : ''}`,
                  onclick: () => {
                    S.agSlot2Mode = mKey;
                    renderDualAccountsSection();
                  },
                },
                mLbl
              )
            )
          ),
          ag2ActionArea
        )
      )
    );

    const cx1 =
      store.findNick('codex-default') ||
      S.nicks.find((n) => store.nickPlatformKey(n) === 'gpt' && n.authMode === 'codex-default') || {
        id: 'codex-default',
        label: 'GPT · Codex #1 (Chính)',
        provider: 'gpt',
        authMode: 'codex-default',
        loggedIn: Boolean(S.status && S.status.codex && S.status.codex.loggedIn),
        canPin: Boolean(S.status && S.status.codex && S.status.codex.loggedIn),
        models: [],
        availableModels: [],
      };
    const cx2 = S.nicks.find((n) => n.id === 'codex-slot-2') || S.nicks.find((n) => n.authMode === 'codex-home') || null;
    const cx1View = store.cockpitNickView(cx1);
    const cx2View = cx2 ? store.cockpitNickView(cx2) : null;
    const bothCxReady = Boolean(cx1View.canAssignTask && cx2View && cx2View.canAssignTask);

    const cx1Btn = h('button', { type: 'button', class: 'btn small' });
    setBtnContent(cx1Btn, 'external', cx1.loggedIn ? 'Mở GPT · Codex #1' : 'Đăng nhập #1');
    cx1Btn.addEventListener('click', () => handleOpenNick(cx1, cx1Btn));

    const cx2Spec = cx2 || {
      id: 'codex-slot-2',
      label: 'GPT · Codex #2 (Song song)',
      provider: 'gpt',
      authMode: 'codex-home',
    };
    const cx2Btn = h('button', { type: 'button', class: 'btn primary small' });
    setBtnContent(
      cx2Btn,
      'external',
      cx2 && cx2.loggedIn ? 'Mở GPT · Codex #2' : i18n.tx(S.lang, 'Tạo & Đăng nhập GPT · Codex #2', 'Đăng nhập GPT · Codex #2')
    );
    cx2Btn.addEventListener('click', () => ensureAndOpenSlotNick(cx2Spec, cx2Btn));

    let cx2ActivateBtn = null;
    if (cx2 && cx2.loggedIn) {
      cx2ActivateBtn = h('button', { type: 'button', class: 'btn small' });
      setBtnContent(cx2ActivateBtn, 'bolt', i18n.tx(S.lang, 'Kích hoạt làm mặc định', 'Kích hoạt'));
      cx2ActivateBtn.addEventListener('click', () => handleActivateNick(cx2, cx2ActivateBtn));
    }

    const cxDualCard = h(
      'div',
      { class: 'dual-card p-codex' },
      h(
        'div',
        { class: 'dual-card-head' },
        h('b', {}, 'GPT · Codex · 2 Hồ Sơ Song Song'),
        bothCxReady
          ? badge('2/2 sẵn sàng', 'ok')
          : cx1View.canAssignTask || (cx2View && cx2View.canAssignTask)
          ? badge('1/2 sẵn sàng', 'warn')
          : badge(i18n.tx(S.lang, '0/2 sẵn sàng', 'chưa sẵn sàng'), 'bad')
      ),
      h(
        'div',
        { class: 'dual-slots' },
        h(
          'div',
          { class: 'dual-slot' },
          h(
            'div',
            { class: 'slot-top' },
            h('div', { class: 'slot-title' }, h('span', { class: 'slot-num' }, 'ACC #1'), h('span', {}, cx1View.primaryTitle || 'GPT · Codex #1')),
            badge(
              cx1View.canAssignTask ? 'Sẵn sàng' : cx1View.readyState === 'exhausted' ? 'Hết lượt 5h' : 'Chưa sẵn sàng',
              cx1View.canAssignTask ? 'ok' : 'warn'
            )
          ),
          h('div', { class: 'muted small' }, i18n.tx(S.lang, 'Phiên ~/.codex gốc trên máy (dùng chung cho Codex CLI & MCP review).', 'Phiên đăng nhập GPT · Codex mặc định (~/.codex).')),
          h('div', { class: 'nick-meta' }, nickQuotaSummary(cx1), cx1Btn)
        ),
        h(
          'div',
          { class: 'dual-slot' },
          h(
            'div',
            { class: 'slot-top' },
            h(
              'div',
              { class: 'slot-title' },
              h('span', { class: 'slot-num' }, 'ACC #2'),
              h('span', {}, (cx2View && cx2View.primaryTitle) || 'GPT · Codex #2 (Cô lập)')
            ),
            cx2View && cx2View.canAssignTask
              ? badge(i18n.tx(S.lang, 'Sẵn sàng song song', 'Sẵn sàng'), 'ok')
              : badge(i18n.tx(S.lang, 'Chưa đăng nhập #2', 'Chưa đăng nhập'), 'warn')
          ),
          h(
            'div',
            { class: 'slot-inline-form' },
            h(
              'div',
              { class: 'muted small' },
              i18n.tx(
                S.lang,
                'Cô lập bằng thư mục CODEX_HOME riêng (~/.agy-team/nicks/codex-slot-2) — chạy song song hoặc bấm Kích hoạt để đổi nhanh auth.json (bảo vệ xoay vòng token).',
                'Cô lập xác thực qua thư mục CODEX_HOME riêng để chạy song song.'
              )
            ),
            cx2 ? nickQuotaSummary(cx2) : null,
            h('div', { class: 'row wrap-row' }, cx2Btn, cx2ActivateBtn)
          )
        )
      )
    );

    setChildren(dualEl, agDualCard, cxDualCard);
  }

  function acctCard(provider, title, badgeEl, ...body) {
    return h('div', { class: `acct p-${provider}` }, h('div', { class: 'acct-title' }, h('b', {}, title), badgeEl), ...body);
  }

  function quotaLines(list) {
    const S = store.state;
    if (!list.length) return h('div', { class: 'muted small' }, i18n.tx(S.lang, 'Chưa có dữ liệu model.', 'Không có model trong snapshot.'));
    const groups = new Map();
    list.forEach((m) => {
      const key = `${m.quotaRemaining}|${m.quotaResets}|${m.weeklyRemaining}`;
      if (!groups.has(key)) groups.set(key, { ...m, names: [] });
      groups.get(key).names.push(m.displayName);
    });
    return h(
      'div',
      { class: 'lines' },
      ...[...groups.values()]
        .flatMap((g) => [
          h(
            'div',
            { class: 'line' },
            h('span', { class: 'grow', title: g.names.join(', ') }, `${g.names.length} model · 5h`),
            quotaBar(g.quotaPercent),
            h('span', {}, g.quotaRemaining || (g.quotaPercent != null ? `${g.quotaPercent}%` : '—')),
            h('span', { class: 'muted small' }, g.quotaRemaining ? i18n.fmtReset(g.quotaResets, S.lang) : '')
          ),
          g.weeklyRemaining
            ? h(
                'div',
                { class: 'line' },
                h('span', { class: 'grow muted' }, 'tuần'),
                quotaBar(g.weeklyPercent),
                h('span', {}, g.weeklyRemaining),
                h('span', { class: 'muted small' }, i18n.fmtReset(g.weeklyResets, S.lang))
              )
            : null,
        ])
        .filter(Boolean)
    );
  }

  async function callSurfaceLoginBtn(provider, key, info, btn, fallbackToast) {
    if (btn) btn.disabled = true;
    try {
      const r = await callBridge('surfaceLogin', provider, key, info || {});
      toast((r && r.hint) || fallbackToast || 'Đã mở bề mặt thực thi');
    } catch (e) {
      toast(e.message || 'Không mở được bề mặt');
    } finally {
      if (btn) btn.disabled = false;
      if (AGY.app) setTimeout(() => AGY.app.refreshStatus(), 3500);
    }
  }

  async function renderAccounts() {
    const S = store.state;
    const topbar = AGY.topbar;
    const { studioSurfaceItem } = AGY.accountCard;

    const timeEl = $('#models-time');
    if (timeEl) {
      timeEl.textContent = S.capturedAt
        ? `${i18n.tx(S.lang, 'Lần làm mới:', 'Cập nhật lúc:')} ${i18n.fmtDateTimeCockpit(S.capturedAt)}`
        : i18n.tx(S.lang, 'Chưa có mốc làm mới hạn mức', 'Chưa có dữ liệu hạn mức');
    }
    renderCockpitOverview();
    renderDualAccountsSection();

    const st = S.status;
    const grid = $('#acct-grid');
    if (!grid) return;
    if (!st) {
      setChildren(grid, h('div', { class: 'muted' }, i18n.tx(S.lang, 'Đang quét trạng thái môi trường...', 'Đang kiểm tra...')));
      return;
    }

    const sf = st.surfaces || {};
    const agSf = sf.antigravity || {};
    const cxSf = sf.codex || {};
    const ghSf = sf.github || {};
    const gemModels = S.models.filter((m) => !store.isLegacyRemovedModel(m) && store.providerOf(m.id) === 'gemini');
    const claudeModels = S.models.filter((m) => !store.isLegacyRemovedModel(m) && store.providerOf(m.id) === 'claude');
    const allDone = (o) => o && o.ide && o.agent && o.cli;
    const anyDone = (o) => o && (o.ide || o.agent || o.cli);
    const headBadge = (o) =>
      allDone(o)
        ? badge('Đủ 3 bề mặt', 'ok')
        : anyDone(o)
        ? badge('Đã kết nối', 'ok')
        : badge('Chưa đăng nhập', 'bad');

    const agAgentLogged = Boolean(agSf.agent || S.ag.connected);
    const agIdeLogged = Boolean(agSf.ide);
    const agCliLogged = Boolean(agSf.cli);
    const agCliSubtitle = agSf.cliVersion
      ? `agy Terminal · ${agSf.cliVersion}`
      : agSf.cliInstalled === false
      ? i18n.tx(S.lang, 'agy Terminal · Chưa thấy CLI trong PATH', 'agy Terminal · Chưa cài CLI')
      : 'agy Terminal · Console thực thi độc lập';

    const agSurfacesList = h(
      'div',
      { class: 'surfaces' },
      studioSurfaceItem({
        icon: 'bolt',
        title: 'AG Agent gốc',
        subtitle:
          agSf.agentInstalled === false
            ? 'Antigravity App · Chưa thấy bộ cài'
            : S.ag.connected
            ? 'Antigravity App · Daemon trực tiếp'
            : 'Antigravity App (Desktop 2.0)',
        loggedIn: agAgentLogged,
        btnIcon: 'external',
        btnLabel: 'Mở AG Agent gốc',
        btnTitle: 'Mở & đưa lên tiền cảnh ứng dụng AG Agent gốc (Antigravity 2.0)',
        onAction: (btn) => topbar.launchAgAgent({}, btn, () => AGY.app && AGY.app.refreshStatus()),
      }),
      studioSurfaceItem({
        icon: 'code',
        title: 'AG IDE',
        subtitle: agSf.ideInstalled === false ? 'Antigravity IDE · Chưa thấy bộ cài' : 'Antigravity IDE · Môi trường code gốc',
        loggedIn: agIdeLogged,
        btnIcon: 'external',
        btnLabel: 'Mở AG IDE',
        btnTitle: 'Mở & đưa lên tiền cảnh Antigravity IDE',
        onAction: (btn) => topbar.launchAgIde('', btn, () => AGY.app && AGY.app.refreshStatus()),
      }),
      studioSurfaceItem({
        icon: 'terminal',
        title: 'AG CLI',
        subtitle: agCliSubtitle,
        loggedIn: agCliLogged,
        btnIcon: 'terminal',
        btnLabel: '>_ Mở AG CLI',
        btnTitle: 'Mở cửa sổ dòng lệnh agy thực thi độc lập',
        onAction: (btn) => topbar.launchAgCli('', btn, () => AGY.app && AGY.app.refreshStatus()),
      })
    );

    const agCard = acctCard(
      'gemini',
      'Antigravity (Gemini · Claude)',
      headBadge({ ide: agIdeLogged, agent: agAgentLogged, cli: agCliLogged }),
      agSurfacesList,
      h('div', { class: 'small muted' }, i18n.tx(S.lang, 'Hạn mức Gemini & Claude trên phiên đang kích hoạt', 'Hạn mức trên phiên chính')),
      quotaLines([...gemModels, ...claudeModels])
    );

    const cx = st.codex || {};
    const codexMcp = st.codexMcp || {};
    const cxCliLogged = Boolean(cxSf.cli || cx.loggedIn);
    const cxIdeLogged = Boolean(cxSf.ide);
    const codexSurfacesList = h(
      'div',
      { class: 'surfaces' },
      studioSurfaceItem({
        icon: 'terminal',
        title: 'Codex CLI',
        subtitle: cx.version ? `codex Terminal · ${cx.version}` : 'codex Terminal (~/.codex)',
        loggedIn: cxCliLogged,
        btnIcon: 'terminal',
        btnLabel: 'Mở Codex CLI',
        btnTitle: 'Mở hoặc đăng nhập lại Codex CLI',
        onAction: (btn) =>
          callSurfaceLoginBtn('codex', 'cli', { forceRelogin: cxCliLogged }, btn, 'Đã mở cửa sổ Codex CLI'),
      }),
      studioSurfaceItem({
        icon: 'code',
        title: 'IDE Extension',
        subtitle: cxSf.ideInstalled ? 'Tiện ích mở rộng GPT · Codex đã cài trên IDE' : 'Tiện ích mở rộng GPT · Codex cho IDE',
        loggedIn: cxIdeLogged,
        btnIcon: 'external',
        btnLabel: 'IDE Extension',
        btnTitle: 'Mở & kiểm tra tiện ích GPT · Codex trên IDE',
        onAction: (btn) =>
          callSurfaceLoginBtn(
            'codex',
            'ide',
            { ideInstalled: Boolean(cxSf.ideInstalled), forceRelogin: cxIdeLogged },
            btn,
            'Đã mở kiểm tra IDE Extension'
          ),
      }),
      studioSurfaceItem({
        icon: 'bolt',
        title: 'Codex MCP Review',
        subtitle: codexMcp.ok
          ? `Tích hợp sẵn ${codexMcp.toolCount} tool review trong Antigravity`
          : 'Tự động review nhánh sau khi đội Agent ghép code',
        loggedIn: Boolean(codexMcp.ok),
        statusText: codexMcp.ok ? `${codexMcp.toolCount} tool sẵn sàng` : 'Chưa bật',
        btnIcon: 'refresh',
        btnLabel: 'Kiểm tra MCP',
        btnTitle: 'Làm mới trạng thái kết nối Codex MCP',
        onAction: async (btn) => {
          if (btn) btn.disabled = true;
          try {
            if (AGY.app) await AGY.app.refreshStatus();
            toast(
              codexMcp.ok
                ? i18n.tx(S.lang, `Codex MCP đang hoạt động (${codexMcp.toolCount} tool)!`, 'Codex MCP sẵn sàng.')
                : i18n.tx(S.lang, 'Đã quét lại trạng thái Codex MCP.', 'Đã kiểm tra lại trạng thái MCP.')
            );
          } finally {
            if (btn) btn.disabled = false;
          }
        },
      })
    );

    const codexCard = acctCard(
      'codex',
      'GPT · Codex (CLI & MCP)',
      cxCliLogged && cxIdeLogged
        ? badge('Đã kết nối', 'ok')
        : cxCliLogged || cxIdeLogged || codexMcp.ok
        ? badge('Sẵn sàng', 'ok')
        : badge('Chưa đăng nhập', 'bad'),
      codexSurfacesList
    );

    const gh = st.gh || {};
    const ghCliLogged = Boolean(gh.loggedIn || ghSf.cli);
    const ghIdeLogged = Boolean(ghSf.ide);
    const ghSurfacesList = h(
      'div',
      { class: 'surfaces' },
      studioSurfaceItem({
        icon: 'terminal',
        title: 'GitHub CLI (gh)',
        subtitle:
          gh.loggedIn && gh.account
            ? `Tài khoản xác thực: ${gh.account}`
            : 'Xác thực gh auth cho đồng bộ nhánh, PR & Release',
        loggedIn: ghCliLogged,
        btnIcon: 'terminal',
        btnLabel: 'Đăng nhập / Kiểm tra GitHub',
        btnTitle: 'Mở đăng nhập hoặc kiểm tra phiên GitHub CLI trên máy',
        onAction: (btn) =>
          callSurfaceLoginBtn('github', 'cli', { forceRelogin: ghCliLogged }, btn, 'Đã mở kiểm tra GitHub CLI'),
      }),
      studioSurfaceItem({
        icon: 'code',
        title: 'Git trên IDE',
        subtitle: 'Xác thực Git Credential khi kéo / đẩy mã nguồn trên IDE',
        loggedIn: ghIdeLogged,
        btnIcon: 'external',
        btnLabel: 'Kiểm tra Git IDE',
        btnTitle: 'Kiểm tra kết nối Git trên IDE',
        onAction: (btn) =>
          callSurfaceLoginBtn('github', 'ide', { forceRelogin: ghIdeLogged }, btn, 'Đã mở kiểm tra Git trên IDE'),
      })
    );

    const ghCard = acctCard(
      'github',
      'GitHub CLI',
      gh.loggedIn ? badge(gh.account || 'đã đăng nhập', 'ok') : headBadge(ghSf),
      ghSurfacesList,
      h(
        'div',
        { class: 'muted small' },
        gh.loggedIn
          ? i18n.tx(S.lang, 'Đã kết nối GitHub CLI — sẵn sàng đồng bộ nhánh & PR.', 'GitHub CLI đã kết nối.')
          : i18n.tx(S.lang, 'Bấm "Đăng nhập / Kiểm tra GitHub" để kết nối gh CLI trên máy.', 'Bấm nút trên để đăng nhập GitHub CLI.')
      )
    );

    setChildren(grid, agCard, codexCard, ghCard);
  }

  async function refreshModels() {
    const S = store.state;
    const btn = $('#btn-refresh-models');
    if (btn) btn.disabled = true;
    try {
      const r = await callBridge('refreshModelsLive');
      toast(i18n.tx(S.lang, `Đã làm mới hạn mức (${r.count} model sẵn sàng)!`, `Đã cập nhật lượt dùng (${r.count} model)`));
    } catch (e) {
      try {
        const fallbackPrompt = await callBridge('refreshModelsPrompt');
        await writeClipboardReliable(fallbackPrompt);
        toast(i18n.tx(S.lang, `Không quét trực tiếp được (${e.message}), đã copy prompt nhờ AG quét giúp.`, 'Đã copy prompt cập nhật model.'));
      } catch {
        toast(e.message || 'Không làm mới được hạn mức');
      }
    } finally {
      if (btn) btn.disabled = false;
    }
    if (AGY.app) await AGY.app.refreshStatus();
  }

  function initCockpitToolbar() {
    const S = store.state;
    const searchEl = $('#ck-search');
    if (searchEl) {
      searchEl.addEventListener('input', (e) => {
        S.acctSearch = e.target.value || '';
        renderCockpitOverview();
      });
    }

    document.querySelectorAll('[data-ck-platform]').forEach((btn) => {
      btn.addEventListener('click', () => {
        S.acctPlatform = btn.dataset.ckPlatform || 'all';
        renderCockpitOverview();
      });
    });

    document.querySelectorAll('[data-ck-state]').forEach((btn) => {
      btn.addEventListener('click', () => {
        S.acctStateFilter = btn.dataset.ckState || 'all';
        renderCockpitOverview();
      });
    });

    const sortEl = $('#ck-sort');
    if (sortEl) {
      sortEl.addEventListener('change', (e) => {
        S.acctSort = e.target.value || 'quota';
        renderCockpitOverview();
      });
    }

    const addNickBtn = $('#ck-btn-add-nick');
    if (addNickBtn) {
      addNickBtn.addEventListener('click', () => {
        const form = $('#nick-form');
        if (form) {
          form.scrollIntoView({ behavior: 'smooth', block: 'center' });
          const visibleInput = form.querySelector('.nick-fields:not([hidden]) input');
          if (visibleInput) setTimeout(() => visibleInput.focus(), 260);
        }
      });
    }

    const cockpitBtn = $('#ck-btn-open-cockpit');
    if (cockpitBtn) {
      cockpitBtn.addEventListener('click', async () => {
        const fn = getBridgeFn('openCockpit');
        if (!fn) {
          toast(i18n.tx(S.lang, 'Chưa tìm thấy ứng dụng Cockpit Tools.', 'Chưa kết nối kênh mở Cockpit Tools.'));
          return;
        }
        cockpitBtn.disabled = true;
        try {
          const r = await fn();
          toast((r && r.hint) || 'Đã mở Cockpit Tools.');
        } catch (e) {
          toast(e.message || 'Không mở được Cockpit Tools');
        } finally {
          cockpitBtn.disabled = false;
        }
      });
    }

    const refreshBtn = $('#btn-refresh-models');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', refreshModels);
    }
  }

  function initNickForm() {
    const S = store.state;
    document.querySelectorAll('.nick-mode-btn').forEach((b) =>
      b.addEventListener('click', () => setNickFormMode(b.dataset.nickMode))
    );
    setNickFormMode(S.nickMode);

    const agBtn = $('#nf-agprofile-btn');
    if (agBtn) {
      agBtn.addEventListener('click', async () => {
        const labelInput = $('#nf-agprofile-label');
        const label = labelInput.value.trim();
        if (!label) {
          toast(i18n.tx(S.lang, 'Đặt tên cho cửa sổ Antigravity phụ trước.', 'Nhập tên cửa sổ Antigravity riêng.'));
          labelInput.focus();
          return;
        }
        agBtn.disabled = true;
        try {
          const id = store.makeNickId('agwin', label);
          const cat = await callBridge('saveNick', { id, label, provider: 'antigravity', authMode: 'ag-profile' });
          store.applyNickCatalog(cat);
          labelInput.value = '';
          if (AGY.app) AGY.app.syncAllViews();
          const openFn = getBridgeFn('openNick') || getBridgeFn('loginNick');
          const lr = openFn ? await openFn(id) : null;
          toast((lr && lr.hint) || 'Đã mở cửa sổ Antigravity độc lập.');
          if (AGY.app) {
            await AGY.app.refreshStatus();
            setTimeout(() => AGY.app.refreshStatus(), 4500);
          }
        } catch (e) {
          toast(e.message || 'Không tạo được cửa sổ Antigravity riêng');
        } finally {
          agBtn.disabled = false;
        }
      });
    }

    const cxBtn = $('#nf-codex-btn');
    if (cxBtn) {
      cxBtn.addEventListener('click', async () => {
        const labelInput = $('#nf-codex-label');
        const label = labelInput.value.trim();
        if (!label) {
          toast(i18n.tx(S.lang, 'Đặt tên cho hồ sơ GPT · Codex phụ trước.', 'Nhập tên hiển thị cho hồ sơ GPT · Codex.'));
          labelInput.focus();
          return;
        }
        cxBtn.disabled = true;
        try {
          const id = store.makeNickId('codex', label);
          const cat = await callBridge('saveNick', { id, label, provider: 'gpt', authMode: 'codex-home' });
          store.applyNickCatalog(cat);
          labelInput.value = '';
          if (AGY.app) AGY.app.syncAllViews();
          const openFn = getBridgeFn('openNick') || getBridgeFn('loginNick');
          const lr = openFn ? await openFn(id) : null;
          toast((lr && lr.hint) || 'Đã tạo hồ sơ GPT · Codex cô lập và mở cửa sổ đăng nhập.');
          if (AGY.app) {
            await AGY.app.refreshStatus();
            setTimeout(() => AGY.app.refreshStatus(), 4000);
          }
        } catch (e) {
          toast(e.message || 'Không tạo được hồ sơ GPT · Codex');
        } finally {
          cxBtn.disabled = false;
        }
      });
    }

    const adcBtn = $('#nf-adc-btn');
    if (adcBtn) {
      adcBtn.addEventListener('click', async () => {
        const labelInput = $('#nf-adc-label');
        const projInput = $('#nf-adc-project');
        const label = labelInput.value.trim();
        const gcpProject = projInput.value.trim();
        if (!label) {
          toast(i18n.tx(S.lang, 'Đặt tên cho hồ sơ ADC trước.', 'Nhập tên hồ sơ Google Cloud ADC.'));
          labelInput.focus();
          return;
        }
        if (!gcpProject || !/^[a-z0-9][a-z0-9.:_-]{1,80}$/i.test(gcpProject)) {
          toast(i18n.tx(S.lang, 'GCP Project ID chưa đúng định dạng.', 'Nhập GCP Project ID hợp lệ.'));
          projInput.focus();
          return;
        }
        adcBtn.disabled = true;
        try {
          const id = store.makeNickId('adc', label);
          const cat = await callBridge('saveNick', {
            id,
            label,
            provider: 'antigravity',
            authMode: 'ag-adc',
            gcpProject,
          });
          store.applyNickCatalog(cat);
          labelInput.value = '';
          projInput.value = '';
          if (AGY.app) AGY.app.syncAllViews();
          const openFn = getBridgeFn('openNick') || getBridgeFn('loginNick');
          const lr = openFn ? await openFn(id) : null;
          toast((lr && lr.hint) || 'Đã tạo hồ sơ Google Cloud ADC.');
          if (AGY.app) {
            await AGY.app.refreshStatus();
            setTimeout(() => AGY.app.refreshStatus(), 4000);
          }
        } catch (e) {
          toast(e.message || 'Không tạo được hồ sơ ADC');
        } finally {
          adcBtn.disabled = false;
        }
      });
    }
  }

  const api = {
    updateCockpitReadyBannerChips,
    renderCockpitReadyBanner,
    handleActivateNick,
    handleOpenNick,
    handleVerifyNickWeb,
    handleRefreshSingleNick,
    handleDeleteNick,
    renderCockpitOverview,
    setNickFormMode,
    nickQuotaSummary,
    ensureAndOpenSlotNick,
    renderDualAccountsSection,
    renderAccounts,
    refreshModels,
    initCockpitToolbar,
    initNickForm,
  };

  AGY.accountsView = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
