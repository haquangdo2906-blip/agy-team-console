(function (root) {
  'use strict';

  const AGY = (root.AGY = root.AGY || {});
  const i18n = AGY.i18n || (typeof require === 'function' ? require('../i18n/messages') : {});
  const store = AGY.store || (typeof require === 'function' ? require('../state/store') : {});

  const { h, iconSvg, planBadgeEl, quotaBar } = store;

  function nickSelect(agent, onPick) {
    const S = store.state;
    const views = S.nicks.map(store.cockpitNickView);
    const readyList = views.filter((v) => v.canAssignTask);
    const notReadyList = views.filter((v) => !v.canAssignTask);
    const sel = h('select', {
      class: 'nick-select',
      title: 'Chọn Nick thực thi cho Agent này',
      'aria-label': 'Chọn Nick thực thi',
      onchange: (e) => onPick(e.target.value),
    });

    if (!readyList.length && !notReadyList.length) {
      sel.append(h('option', { value: '' }, i18n.tx(S.lang, '— Chưa có nick nào đăng nhập —', '— Chưa có nick khả dụng —')));
    } else {
      sel.append(h('option', { value: '' }, i18n.tx(S.lang, '— Chọn Nick thực thi —', '— Chọn Nick thực thi —')));
      if (readyList.length) {
        const ogReady = h('optgroup', { label: i18n.tx(S.lang, 'Nick Sẵn sàng (Còn hạn mức)', 'Tài khoản Sẵn sàng') });
        readyList.forEach((v) => {
          const tierPart = v.planTier ? ` · ${v.planTier}` : ` · ${v.platformLabel}`;
          const activePrefix = v.isCurrent ? '[Đang bật] ' : '';
          ogReady.append(
            h(
              'option',
              { value: v.nick.id },
              `${activePrefix}${v.primaryTitle}${tierPart} · ${v.readyQuotaPct}% (${v.availModels.length} model)`
            )
          );
        });
        sel.append(ogReady);
      }
      if (notReadyList.length) {
        const ogOther = h('optgroup', { label: i18n.tx(S.lang, 'Tạm hết lượt 0% / Cần xác minh', 'Chưa sẵn sàng') });
        notReadyList.forEach((v) => {
          const tag =
            v.readyState === 'needs_verification'
              ? 'Cần xác minh web'
              : v.readyState === 'exhausted' || v.readyQuotaPct <= 0
              ? 'Hết lượt 0%'
              : 'Chưa đăng nhập';
          const tierPart = v.planTier ? ` · ${v.planTier}` : '';
          ogOther.append(h('option', { value: v.nick.id }, `[${tag}] ${v.primaryTitle}${tierPart}`));
        });
        sel.append(ogOther);
      }
    }

    if (agent.nickId && !views.some((v) => v.nick.id === agent.nickId)) {
      sel.append(h('option', { value: agent.nickId }, `[Cần kiểm tra] ${agent.nickId}`));
    }
    sel.value = agent.nickId || '';
    return sel;
  }

  function modelSelect(agent, nick, onPick) {
    const S = store.state;
    const sel = h('select', {
      class: 'model-select',
      title: 'Chọn Model đúng theo Nick và Gói đăng ký',
      'aria-label': 'Chọn Agent / Model theo Gói',
      onchange: (e) => onPick(e.target.value),
    });

    if (S.nicks.length && !nick) {
      sel.append(h('option', { value: '' }, i18n.tx(S.lang, '— Chọn Nick ở trên trước —', '— Chọn Nick trước —')));
      if (agent.model) {
        sel.append(h('option', { value: agent.model }, `[Chưa gắn nick] ${store.displayName(agent.model, null)}`));
      }
      sel.value = agent.model || '';
      return sel;
    }

    if (!S.nicks.length) {
      const fallbackAvail = S.available.filter((m) => !store.isLegacyRemovedModel(m));
      sel.append(h('option', { value: '' }, i18n.tx(S.lang, '— Chọn Model khả dụng —', '— Chọn Model —')));
      fallbackAvail.forEach((m) => {
        sel.append(h('option', { value: m.id }, m.displayName || m.id));
      });
      sel.value = agent.model || '';
      return sel;
    }

    const { tier, avail, exhausted } = store.modelsForNickByTier(nick);
    const tierLabel = tier || store.nickProviderLabel(nick.provider, nick.authMode);

    const emptyText = avail.length
      ? i18n.tx(S.lang, `— Chọn Model theo gói ${tierLabel} —`, `— Chọn Model gói ${tierLabel} —`)
      : nick.readyState === 'needs_verification'
      ? i18n.tx(S.lang, '— Nick cần xác minh web trước —', '— Tài khoản cần xác minh web —')
      : i18n.tx(S.lang, `— Gói ${tierLabel} hiện tạm hết lượt 0% —`, '— Chưa có model còn lượt —');
    sel.append(h('option', { value: '' }, emptyText));

    if (avail.length) {
      const ogAvail = h('optgroup', {
        label: i18n.tx(S.lang, `Model khả dụng theo gói ${tierLabel}`, `Model khả dụng theo gói ${tierLabel}`),
      });
      avail.forEach((m) => {
        const q5 = m.quotaRemaining || (m.quotaPercent != null ? `${Math.round(Number(m.quotaPercent))}%` : '');
        const qw = m.weeklyRemaining || (m.weeklyPercent != null ? `${Math.round(Number(m.weeklyPercent))}%` : '');
        const suffix = `${q5 ? ` · 5h ${q5}` : ''}${qw ? ` · tuần ${qw}` : ''}`;
        ogAvail.append(h('option', { value: m.id }, `${m.displayName || m.id}${suffix}`));
      });
      sel.append(ogAvail);
    }

    if (exhausted.length) {
      const ogEx = h('optgroup', {
        label: i18n.tx(S.lang, 'Model tạm hết lượt 0%', 'Model tạm hết lượt 0%'),
      });
      exhausted.forEach((m) => {
        const reason = m.weeklyPercent != null && Number(m.weeklyPercent) <= 0 ? '0% tuần' : '0% 5h';
        ogEx.append(
          h(
            'option',
            { value: m.id, disabled: agent.model !== m.id },
            `[${reason}] ${m.displayName || m.id}`
          )
        );
      });
      sel.append(ogEx);
    }

    if (agent.model && !avail.some((m) => m.id === agent.model) && !exhausted.some((m) => m.id === agent.model)) {
      sel.append(
        h(
          'option',
          { value: agent.model },
          `[Không thuộc gói ${tierLabel}] ${store.displayName(agent.model, nick)}`
        )
      );
    }

    sel.value = agent.model || '';
    return sel;
  }

  function resolveAgentLiveStatus(task, agent, autoName) {
    if (!task) return null;
    const states = task.agentStates && typeof task.agentStates === 'object' ? task.agentStates : null;
    const key = agent.name || autoName;
    if (states && (states[key] || states[agent.name])) {
      return states[key] || states[agent.name];
    }
    const secSessions = Array.isArray(task.secondarySessions) ? task.secondarySessions : [];
    if (agent.nickId && secSessions.length) {
      const match = secSessions.find((s) => s && (s.nickId === agent.nickId || s.accountKey === agent.nickId));
      if (match) {
        if (match.error) return 'error';
        if (match.status === 'done') return 'done';
        if (match.pushed) return 'working';
      }
    }
    return null;
  }

  function renderAgentTile(a, i, { task, dualInfo, secondaryNickIds, onDirty, onRerender, onSyncAg2, onCopySecondary }) {
    const S = store.state;
    const nick = store.findNick(a.nickId);
    const nv = nick ? store.cockpitNickView(nick) : null;
    const p = a.model ? store.providerOf(a.model) : store.nickColorKey(nick);
    const m = store.findNickModel(nick, a.model) || (!nick ? store.modelInfo(a.model) : null);
    const autoProvider = a.model ? store.providerOf(a.model) : nick ? store.nickColorKey(nick) : 'agent';
    const autoName = `${autoProvider}-${i + 1}`;
    const liveStatus = resolveAgentLiveStatus(task, a, autoName);

    const nameInput = h('input', {
      class: 'agent-name-input',
      value: a.name || '',
      placeholder: autoName,
      title: 'Tên định danh Agent trên swarm (để trống sẽ tự đặt)',
      'aria-label': 'Tên định danh Agent',
      oninput: (e) => {
        a.name = e.target.value;
        onDirty();
      },
    });

    const miniMana =
      a.model && m
        ? h(
            'span',
            { class: 'agent-mini-quota', title: m.quotaResets ? i18n.fmtReset(m.quotaResets, S.lang) : '' },
            quotaBar(m.quotaPercent),
            h(
              'span',
              {},
              m.quotaRemaining ||
                (m.quotaPercent != null ? `${Math.round(Number(m.quotaPercent))}%` : m.weeklyRemaining ? `W:${m.weeklyRemaining}` : 'OK')
            )
          )
        : nv
        ? h('span', { class: 'agent-mini-quota' }, `${nv.availModels.length} model`)
        : null;

    const provAttr = store.agentProviderAttr(a);
    const provDot = h('span', {
      class: `agent-prov-dot p-${p}`,
      'data-provider': provAttr,
      'aria-hidden': 'true',
    });

    const liveBadge =
      liveStatus === 'working'
        ? h('span', { class: 'agent-live-badge working' }, i18n.tx(S.lang, 'Đang chạy', 'Đang chạy'))
        : liveStatus === 'done'
        ? h('span', { class: 'agent-live-badge done' }, i18n.tx(S.lang, 'Xong', 'Hoàn tất'))
        : liveStatus === 'error'
        ? h('span', { class: 'agent-live-badge error' }, 'Lỗi')
        : null;

    const removeTitle = i18n.tx(S.lang, 'Xoá ô Agent này', 'Xoá Agent');
    return h(
      'div',
      { class: `agent p-${p}` },
      h(
        'div',
        { class: 'agent-top' },
        provDot,
        h('div', { class: 'agent-handle' }, h('span', { class: 'agent-at' }, '@'), nameInput),
        liveBadge,
        nv && nv.planTier ? planBadgeEl(nv.planTier) : null,
        h(
          'button',
          {
            type: 'button',
            class: 'icon-btn',
            title: removeTitle,
            'aria-label': removeTitle,
            onclick: () => {
              task.agents.splice(i, 1);
              onDirty();
              onRerender();
              onSyncAg2();
            },
          },
          iconSvg('close')
        )
      ),
      h(
        'div',
        { class: 'agent-field-block' },
        h(
          'div',
          { class: 'agent-field-head' },
          h('span', { class: 'agent-field-label' }, i18n.tx(S.lang, 'Nick thực thi & Gói', 'Nick thực thi & Gói')),
          nv
            ? h(
                'span',
                { class: `pin-tag ${nv.canAssignTask ? 'ok' : 'warn'}` },
                nv.canAssignTask
                  ? `${nv.readyQuotaPct}%`
                  : nv.readyState === 'needs_verification'
                  ? 'Xác minh'
                  : '0% hết lượt'
              )
            : null
        ),
        nickSelect(a, (v) => {
          a.nickId = v;
          const nextNick = store.findNick(v);
          const { avail } = store.modelsForNickByTier(nextNick);
          if (!a.model || !avail.some((x) => x.id === a.model)) {
            a.model = store.defaultModelForNick(v);
            if (!a.name || /^(gpt|gemini|claude|codex|other|agent)-\d+$/.test(a.name)) a.name = '';
          }
          onDirty();
          onRerender();
          onSyncAg2();
        }),
        nv
          ? h(
              'div',
              { class: 'agent-nick-sub' },
              h('span', { class: 'agent-nick-email', title: nv.primaryTitle }, nv.primaryTitle),
              nick && secondaryNickIds.has(nick.id) && (dualInfo.hasDualGoogle || dualInfo.secondaryAgNicks.length >= 1)
                ? h(
                    'button',
                    {
                      type: 'button',
                      class: 'agent-copy-win-btn',
                      title: i18n.tx(
                        S.lang,
                        `Copy prompt riêng chỉ cho cửa sổ ${nv.primaryTitle}`,
                        `Copy prompt riêng cho cửa sổ ${nv.primaryTitle}`
                      ),
                      onclick: () => onCopySecondary(nick.id),
                    },
                    iconSvg('copy'),
                    h('span', {}, 'Copy riêng')
                  )
                : h('span', { class: 'muted', title: nick.pinReason || '' }, i18n.pinModeShort(nick))
            )
          : h(
              'div',
              { class: 'agent-nick-sub' },
              h(
                'span',
                { class: 'warn-text' },
                a.nickId ? `Hồ sơ không tồn tại: ${a.nickId}` : i18n.tx(S.lang, 'Chưa chọn nick thực thi', 'Chưa chọn nick')
              )
            )
      ),
      h(
        'div',
        { class: 'agent-field-block' },
        h(
          'div',
          { class: 'agent-field-head' },
          h(
            'span',
            { class: 'agent-field-label' },
            nv && nv.planTier ? `Model gói ${nv.planTier}` : i18n.tx(S.lang, 'Model theo Nick', 'Model theo Nick')
          ),
          miniMana
        ),
        modelSelect(a, nick, (v) => {
          a.model = v;
          if (!a.name || /^(gpt|gemini|claude|codex|other|agent)-\d+$/.test(a.name)) a.name = '';
          onDirty();
          onRerender();
        })
      ),
      h('textarea', {
        class: 'agent-mission',
        'aria-label': 'Nhiệm vụ riêng của Agent',
        placeholder: i18n.tx(
          S.lang,
          'Nhiệm vụ riêng của Agent này (VD: Thiết kế giao diện bảng điều phối)...',
          'Nhập nhiệm vụ riêng cho Agent này...'
        ),
        value: a.mission || '',
        oninput: (e) => {
          a.mission = e.target.value;
          onDirty();
        },
      })
    );
  }

  function renderAddAgentTile(readyCount, onAdd) {
    const S = store.state;
    return h(
      'button',
      {
        type: 'button',
        class: 'agent-add-tile',
        title: i18n.tx(S.lang, 'Thêm một ô Agent vuông mới vào đội hình', 'Thêm ô Agent mới'),
        onclick: onAdd,
      },
      h('span', { class: 'add-tile-plus', 'aria-hidden': 'true' }, iconSvg('plus', '', 18)),
      h('span', { class: 'add-tile-title' }, i18n.tx(S.lang, 'Thêm ô Agent', 'Thêm ô Agent')),
      h(
        'span',
        { class: 'add-tile-sub' },
        readyCount > 0
          ? i18n.tx(S.lang, `Đang có ${readyCount} nick đạt ngưỡng chia việc song song`, `${readyCount} nick sẵn sàng để phân công`)
          : i18n.tx(S.lang, 'Thêm Agent mới và gắn Nick thực thi', 'Thêm Agent mới')
      )
    );
  }

  const api = {
    nickSelect,
    modelSelect,
    resolveAgentLiveStatus,
    renderAgentTile,
    renderAddAgentTile,
  };

  AGY.agentTile = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
