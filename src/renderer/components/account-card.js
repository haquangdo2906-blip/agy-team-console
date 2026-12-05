(function (root) {
  'use strict';

  const AGY = (root.AGY = root.AGY || {});
  const i18n = AGY.i18n || (typeof require === 'function' ? require('../i18n/messages') : {});
  const store = AGY.store || (typeof require === 'function' ? require('../state/store') : {});

  const { h, iconSvg, setBtnContent, badge, planBadgeEl, ensurePctBarRule, writeClipboardReliable, toast } = store;

  function renderQuotaCell(cell) {
    const S = store.state;
    const blocked = Boolean(cell.blockedByWeekly);
    const hasPct = !blocked && cell.pct !== null && cell.pct !== undefined && Number.isFinite(Number(cell.pct));
    const pctNum = hasPct ? Math.max(0, Math.min(100, Math.round(Number(cell.pct)))) : blocked ? 0 : null;

    let stateCls = 'unknown';
    if (pctNum !== null) {
      if (pctNum >= 50) stateCls = 'ok';
      else if (pctNum >= 15) stateCls = 'warn';
      else stateCls = 'bad';
    }

    const barPct = pctNum !== null ? pctNum : 100;
    ensurePctBarRule(barPct);
    const qbar = h('div', { class: `ck-qbar ${stateCls}` }, h('i', { 'data-pct': String(barPct) }));
    const subText = i18n.fmtCockpitCountdown(cell.resetAt, cell.note, blocked, S.lang);

    return h(
      'div',
      { class: 'ck-qbox' },
      h(
        'div',
        { class: 'ck-qtop' },
        h('span', { class: 'ck-qlabel', title: cell.label || '' }, cell.label || ''),
        h('span', { class: `ck-qpct ${stateCls}` }, pctNum !== null ? `${pctNum}%` : '—')
      ),
      qbar,
      h('div', { class: `ck-qsub ${blocked ? 'blocked' : ''}`, title: subText }, subText)
    );
  }

  function studioSurfaceItem({ icon, title, subtitle, loggedIn, statusText, btnIcon, btnLabel, btnTitle, onAction }) {
    const S = store.state;
    const stateBadge = badge(
      statusText || (loggedIn ? i18n.tx(S.lang, 'Đã đăng nhập', 'Đã đăng nhập') : i18n.tx(S.lang, 'Chưa đăng nhập', 'Chưa đăng nhập')),
      loggedIn ? 'ok' : 'warn'
    );
    const actBtn = h('button', {
      type: 'button',
      class: 'btn small surface-open-btn',
      title: btnTitle || btnLabel,
    });
    setBtnContent(actBtn, btnIcon || 'external', btnLabel);
    actBtn.addEventListener('click', () => onAction(actBtn));
    return h(
      'div',
      { class: `surface ${loggedIn ? 'done' : ''}`.trim() },
      h(
        'div',
        { class: 'surface-info' },
        h(
          'div',
          { class: 'surface-head-row' },
          iconSvg(icon || 'bolt', 'surface-ic', 14),
          h('span', { class: 'surface-label' }, title),
          stateBadge
        ),
        h('div', { class: 'surface-sub', title: subtitle }, subtitle)
      ),
      actBtn
    );
  }

  function renderCockpitCard(v, handlers = {}) {
    const S = store.state;
    const n = v.nick;
    const colorKey = store.nickColorKey(n);
    const offlineClass = !n.loggedIn && !v.cockpitReady && v.readyState !== 'needs_verification' ? 'is-offline' : '';
    const currentClass = v.isCurrent ? 'is-current' : '';
    const readyClass = v.isReady ? 'is-ready' : v.cockpitReady ? 'is-cockpit-ready' : '';

    const headBadges = [];
    if (v.planTier) headBadges.push(planBadgeEl(v.planTier));
    if (v.isCurrent) {
      headBadges.push(h('span', { class: 'ck-pill current' }, i18n.tx(S.lang, 'Đang kích hoạt', 'Đang kích hoạt')));
    } else if (v.readyState === 'needs_verification') {
      headBadges.push(h('span', { class: 'ck-pill verify' }, 'CẦN XÁC MINH WEB'));
    } else if (v.readyState === 'exhausted') {
      headBadges.push(h('span', { class: 'ck-pill exhausted' }, i18n.tx(S.lang, 'Hết lượt 5h', 'Hết lượt 5h')));
    } else if (v.isReady || v.cockpitReady) {
      headBadges.push(h('span', { class: 'ck-pill ready' }, 'Sẵn sàng'));
    } else {
      headBadges.push(h('span', { class: 'ck-pill offline' }, 'Chưa đăng nhập'));
    }

    let bodyContent = null;
    if (v.readyState === 'needs_verification') {
      const verifyBtn = h(
        'button',
        { type: 'button', class: 'btn primary small' },
        iconSvg('alert'),
        h('span', { class: 'btn-label' }, 'Xác minh web')
      );
      verifyBtn.addEventListener('click', () => handlers.onVerifyWeb && handlers.onVerifyWeb(n, verifyBtn));
      const copyLinkBtn = h(
        'button',
        { type: 'button', class: 'btn small' },
        iconSvg('copy'),
        h('span', { class: 'btn-label' }, 'Sao chép link xác minh')
      );
      copyLinkBtn.addEventListener('click', async () => {
        try {
          await writeClipboardReliable(v.verifyUrl || i18n.DEFAULT_VERIFY_URL);
          toast(i18n.tx(S.lang, 'Đã sao chép liên kết xác minh vào clipboard.', 'Đã sao chép liên kết xác minh.'));
        } catch (e) {
          toast(e.message || 'Không sao chép được liên kết');
        }
      });
      bodyContent = h(
        'div',
        { class: 'ck-verify-box' },
        h('div', { class: 'ck-verify-actions' }, verifyBtn, copyLinkBtn),
        h('div', { class: 'ck-empty-quota' }, 'Tài khoản Google yêu cầu xác minh trên trình duyệt trước khi lấy hạn mức')
      );
    } else if (Array.isArray(v.quotaGrid) && v.quotaGrid.length > 0) {
      bodyContent = h('div', { class: 'ck-quota-grid' }, ...v.quotaGrid.map(renderQuotaCell));
    } else {
      const sampleModels = v.availModels.slice(0, 4).map((m) => m.displayName || m.id);
      bodyContent = h(
        'div',
        { class: 'ck-model-summary' },
        h(
          'div',
          { class: 'ck-model-summary-head' },
          n.loggedIn || v.cockpitReady
            ? `${v.availModels.length} model sẵn sàng theo gói ${v.planTier || 'Mặc định'}`
            : i18n.tx(S.lang, 'Chưa đăng nhập hồ sơ này', 'Tài khoản chưa đăng nhập')
        ),
        sampleModels.length
          ? h('div', { class: 'model-pills' }, ...sampleModels.map((nm) => h('span', { class: 'model-pill' }, nm)))
          : h(
              'div',
              { class: 'muted small' },
              n.pinReason || i18n.tx(S.lang, 'Bấm "Mở cửa sổ" bên dưới để đăng nhập và nạp hạn mức.', 'Bấm "Mở cửa sổ" để đăng nhập.')
            )
      );
    }

    const activateBtn = h(
      'button',
      {
        type: 'button',
        class: `ck-main-btn ${v.isCurrent ? 'is-active-nick' : 'activate'}`.trim(),
        disabled: !v.isCurrent && !v.canActivate && v.readyState === 'needs_verification',
        title: v.isCurrent
          ? i18n.tx(S.lang, 'Tài khoản này đang là nick chính đang dùng', 'Tài khoản đang kích hoạt')
          : i18n.tx(S.lang, 'Chuyển tài khoản này làm nick chính qua Cockpit Tools / Auth', 'Kích hoạt làm tài khoản chính'),
      },
      iconSvg(v.isCurrent ? 'check' : 'bolt'),
      h('span', {}, v.isCurrent ? 'Đang dùng' : 'Kích hoạt')
    );
    activateBtn.addEventListener('click', () => handlers.onActivate && handlers.onActivate(n, activateBtn));

    const openWinBtn = h(
      'button',
      {
        type: 'button',
        class: 'ck-main-btn',
        title: i18n.tx(
          S.lang,
          'Mở thực sự cửa sổ Antigravity / cửa sổ riêng --user-data-dir / terminal GPT · Codex',
          'Mở cửa sổ ứng dụng của tài khoản này'
        ),
      },
      iconSvg('external'),
      h('span', {}, 'Mở cửa sổ')
    );
    openWinBtn.addEventListener('click', () => handlers.onOpen && handlers.onOpen(n, openWinBtn));

    const assignTaskBtn = h(
      'button',
      {
        type: 'button',
        class: 'ck-main-btn assign',
        disabled: !v.canAssignTask,
        title: v.canAssignTask
          ? i18n.tx(S.lang, `Giao việc ngay bằng ${v.primaryTitle} (${v.readyQuotaPct}%)`, `Giao việc bằng ${v.primaryTitle}`)
          : i18n.tx(S.lang, 'Nick này hiện hết lượt 0% hoặc chưa xác minh nên tạm khoá Giao việc', 'Tài khoản chưa đủ hạn mức khả dụng (> 0%)'),
      },
      iconSvg('plus'),
      h('span', {}, 'Giao việc')
    );
    assignTaskBtn.addEventListener('click', () => handlers.onAssignTask && handlers.onAssignTask(n.id));

    const timeText = v.lastSwitchedAt
      ? `Chuyển: ${i18n.fmtDateTimeCockpit(v.lastSwitchedAt)}`
      : v.lastRefreshedAt
      ? `Làm mới: ${i18n.fmtDateTimeCockpit(v.lastRefreshedAt)}`
      : i18n.tx(S.lang, 'Chưa có mốc làm mới', 'Chưa cập nhật');

    // Explicit "Làm mới hạn mức thật" button calling refreshNickQuota
    const refreshRealBtn = h(
      'button',
      {
        type: 'button',
        class: 'ck-act-btn ck-refresh-real-btn',
        title: i18n.tx(S.lang, 'Quét hạn mức thật trực tiếp từ Cockpit / Daemon', 'Làm mới hạn mức thật'),
        'aria-label': 'Làm mới hạn mức thật',
      },
      iconSvg('refresh'),
      h('span', { class: 'btn-label' }, 'Làm mới hạn mức thật')
    );
    refreshRealBtn.addEventListener('click', () => handlers.onRefreshQuota && handlers.onRefreshQuota(n, refreshRealBtn));

    const copyActBtn = h(
      'button',
      {
        type: 'button',
        class: 'ck-act-btn ck-icon-btn',
        title: i18n.tx(S.lang, 'Sao chép email tài khoản', 'Sao chép email'),
        'aria-label': i18n.tx(S.lang, 'Sao chép email tài khoản', 'Sao chép email'),
      },
      iconSvg('copy')
    );
    copyActBtn.addEventListener('click', async () => {
      try {
        await writeClipboardReliable(v.email || v.primaryTitle);
        toast(`Đã sao chép "${v.email || v.primaryTitle}"`);
      } catch (e) {
        toast(e.message || 'Không sao chép được');
      }
    });

    let deleteActBtn = null;
    if (!n.builtIn) {
      const confirming = S.confirmDeleteNickId === n.id;
      const delLabel = i18n.tx(S.lang, 'Xoá hồ sơ phụ này', 'Xoá hồ sơ');
      deleteActBtn = h(
        'button',
        {
          type: 'button',
          class: `ck-act-btn ck-icon-btn danger ${confirming ? 'confirming' : ''}`.trim(),
          title: delLabel,
          'aria-label': delLabel,
        },
        confirming ? [iconSvg('trash'), h('span', { class: 'btn-label' }, 'Xoá?')] : iconSvg('trash')
      );
      deleteActBtn.addEventListener('click', () => handlers.onDelete && handlers.onDelete(n, deleteActBtn));
    }

    const avatarEl = h(
      'div',
      {
        class: 'ck-avatar',
        'data-provider': v.platformKey,
        'aria-hidden': 'true',
      },
      store.nickMonogram(v)
    );

    const keySummaryTitle = [v.accountKey ? `accountKey: ${v.accountKey}` : null, v.aliasIds.length ? `aliasIds: ${v.aliasIds.join(', ')}` : null]
      .filter(Boolean)
      .join(' · ');

    return h(
      'article',
      {
        class: `ck-card p-${colorKey} ${currentClass} ${readyClass} ${offlineClass}`.trim(),
        'data-nick-id': n.id,
        'data-account-key': v.accountKey || '',
      },
      h(
        'div',
        { class: 'ck-card-head' },
        avatarEl,
        h(
          'div',
          { class: 'ck-ident' },
          h('div', { class: 'ck-email selectable', title: v.primaryTitle }, v.primaryTitle),
          v.secondaryLabel ? h('div', { class: 'ck-sublabel', title: v.secondaryLabel }, v.secondaryLabel) : null
        ),
        h('div', { class: 'ck-head-badges' }, ...headBadges)
      ),
      h(
        'div',
        { class: 'ck-card-tags' },
        h('span', { class: 'ck-meta-tag platform' }, v.platformLabel),
        h('span', { class: 'ck-meta-tag' }, i18n.authModeReadable(n.authMode, n)),
        h('span', { class: 'ck-meta-tag mono' }, `${v.availModels.length} model khả dụng`),
        v.accountKey || v.aliasIds.length
          ? h(
              'span',
              { class: 'ck-meta-tag key-tag', title: keySummaryTitle },
              v.accountKey || `alias:${v.aliasIds.length}`
            )
          : null
      ),
      h('div', { class: 'ck-card-body' }, bodyContent),
      h('div', { class: 'ck-primary-actions' }, activateBtn, openWinBtn, assignTaskBtn),
      h(
        'div',
        { class: 'ck-card-foot' },
        h('span', { class: 'ck-foot-time', title: timeText }, timeText),
        h('div', { class: 'ck-foot-actions' }, refreshRealBtn, copyActBtn, deleteActBtn)
      )
    );
  }

  const api = {
    renderQuotaCell,
    studioSurfaceItem,
    renderCockpitCard,
  };

  AGY.accountCard = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
