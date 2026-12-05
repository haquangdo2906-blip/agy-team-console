(function (root) {
  'use strict';

  const AGY = (root.AGY = root.AGY || {});
  const i18n = AGY.i18n || (typeof require === 'function' ? require('../i18n/messages') : {});
  const store = AGY.store || (typeof require === 'function' ? require('../state/store') : {});

  const { $, h, setChildren, iconSvg, setBtnContent, badge, planBadgeEl, toast, getBridgeFn, callBridge, writeClipboardReliable } = store;

  function renderBoardStatsOnly() {
    const S = store.state;
    const statsEl = $('#board-stats');
    if (!statsEl) return;
    const readyCount = store.readyViewsMatchingThreshold(S.readyMinPct).length;
    statsEl.textContent = `${S.tasks.length} ${i18n.tx(S.lang, 'việc', 'việc')} · ${readyCount} ${i18n.tx(S.lang, 'nick đạt ngưỡng', 'nick sẵn sàng')}`;
  }

  function updateStagePillContent(sel, labelText, countNum, isActive) {
    const btn = $(sel);
    if (!btn) return;
    btn.classList.toggle('active', isActive);
    setChildren(
      btn,
      h('span', {}, labelText),
      h('span', { class: 'stage-count' }, String(countNum))
    );
  }

  function taskMatchesBoardSearch(task, qLower) {
    if (!qLower) return true;
    const agents = Array.isArray(task.agents) ? task.agents : [];
    const nickParts = agents.map((a) => {
      const n = store.findNick(a.nickId);
      if (!n) return `${a.nickId || ''} ${a.model || ''} ${a.name || ''}`;
      const v = store.cockpitNickView(n);
      return `${v.primaryTitle} ${v.email} ${v.planTier} ${a.model || ''} ${a.name || ''}`;
    });
    const hay = [task.title, task.goal, task.conversationId, ...nickParts].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(qLower);
  }

  function taskHasNickIssue(task) {
    const agents = Array.isArray(task && task.agents) ? task.agents : [];
    for (const a of agents) {
      if (!a || !a.nickId) continue;
      const n = store.findNick(a.nickId);
      if (!n) return true;
      const v = store.cockpitNickView(n);
      if (v.readyState === 'needs_verification' || v.readyState === 'exhausted' || v.readyState === 'offline' || v.readyQuotaPct <= 0) {
        return true;
      }
    }
    return false;
  }

  function primaryNickBadgeForCard(task) {
    const agents = Array.isArray(task && task.agents) ? task.agents : [];
    const firstWithNick = agents.find((a) => a && a.nickId && store.findNick(a.nickId));
    if (!firstWithNick) return null;
    const v = store.cockpitNickView(store.findNick(firstWithNick.nickId));
    const shortIdentity = v.email ? v.email.split('@')[0] : v.primaryTitle;
    const pctState =
      v.readyState === 'needs_verification' || v.readyQuotaPct <= 0
        ? 'bad'
        : v.readyQuotaPct < 25
        ? 'warn'
        : '';
    const pctText =
      v.readyState === 'needs_verification'
        ? 'Xác minh'
        : v.readyState === 'offline'
        ? 'Offline'
        : `${v.readyQuotaPct}%`;

    return h(
      'span',
      {
        class: 'card-nick-summary',
        title: `${v.primaryTitle} · ${v.planTier || v.platformLabel} · ${pctText}`,
      },
      h('span', { class: 'card-nick-name' }, shortIdentity),
      v.planTier ? planBadgeEl(v.planTier) : null,
      h('span', { class: `card-nick-pct ${pctState}`.trim() }, pctText)
    );
  }

  function summarizeTaskLiveProgress(task) {
    const states = task && task.agentStates && typeof task.agentStates === 'object' ? Object.values(task.agentStates) : [];
    const workingCount = states.filter((s) => s === 'working').length;
    const doneCount = states.filter((s) => s === 'done').length;
    if (!states.length) return null;
    if (workingCount > 0) {
      return h('span', { class: 'agent-live-badge working' }, `${workingCount} đang chạy`);
    }
    if (doneCount > 0) {
      return h('span', { class: 'agent-live-badge done' }, `${doneCount} xong`);
    }
    return null;
  }

  function renderSecondarySessionsStrip(task) {
    const sessions = Array.isArray(task && task.secondarySessions) ? task.secondarySessions.filter(Boolean) : [];
    if (!sessions.length) return null;
    return h(
      'div',
      { class: 'secondary-sessions-strip' },
      ...sessions.map((s) => {
        const cls = s.error ? 'error' : s.status === 'done' ? 'done' : s.pushed ? 'pushed' : '';
        const who = s.email || s.nickId || 'AG #2';
        const stateTxt = s.error ? 'Lỗi' : s.status === 'done' ? 'Xong' : s.pushed ? 'Đã đẩy' : 'Chờ';
        const convShort = s.conversationId ? ` (${String(s.conversationId).slice(0, 6)})` : '';
        return h(
          'span',
          {
            class: `secondary-session-pill ${cls}`.trim(),
            title: s.error || `${who} · ${stateTxt}${convShort}`,
          },
          `${who}: ${stateTxt}${convShort}`
        );
      })
    );
  }

  function compactTaskCard(t) {
    const S = store.state;
    const drawer = AGY.taskDrawer;
    const agentsList = Array.isArray(t.agents) ? t.agents : [];
    const hasAlert = taskHasNickIssue(t);
    const provDots = agentsList.slice(0, 5).map((agItem) => {
      const pKey = store.agentProviderAttr(agItem);
      return h('span', {
        class: `prov-dot p-${pKey}`,
        'data-provider': pKey,
        title: i18n.NICK_PROVIDER_LABEL[pKey] || pKey,
      });
    });
    const provWrap = provDots.length ? h('span', { class: 'card-providers', 'aria-hidden': 'true' }, ...provDots) : null;
    const nickPill = primaryNickBadgeForCard(t);
    const livePill = summarizeTaskLiveProgress(t);

    const activateCard = () => {
      if (S.current && S.current.id === t.id && !$('#drawer-backdrop').hidden) return;
      if (drawer && !drawer.confirmDiscardIfDirty()) return;
      if (drawer) drawer.openDrawer(t.id);
    };
    const titleText = t.title || i18n.tx(S.lang, 'Việc chưa đặt tên', '(chưa đặt tên)');

    return h(
      'article',
      {
        class: `card ${S.current && S.current.id === t.id ? 'selected' : ''} ${hasAlert ? 'has-nick-alert' : ''}`.trim(),
        'data-task-id': t.id || '',
        onclick: (e) => {
          if (e && e.target && typeof e.target.closest === 'function' && e.target.closest('button')) return;
          activateCard();
        },
      },
      h(
        'button',
        {
          type: 'button',
          class: 'card-main-btn',
          'aria-label': `${titleText} — ${i18n.statusLabel(t.status, S.lang)}`,
          onclick: (e) => {
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
            activateCard();
          },
        },
        h(
          'div',
          { class: 'card-top' },
          h(
            'span',
            { class: 'row' },
            h('span', { class: 'card-status-dot', 'aria-hidden': 'true' }),
            h('span', { class: 'card-tag' }, i18n.statusLabel(t.status, S.lang)),
            livePill,
            hasAlert ? badge(i18n.tx(S.lang, '0% / Xác minh', 'Kiểm tra nick'), 'bad') : null
          ),
          h('span', { class: 'card-time' }, i18n.fmtTime(t.updatedAt))
        ),
        h('div', { class: 'card-title' }, titleText)
      ),
      h(
        'div',
        { class: 'card-foot' },
        h(
          'div',
          { class: 'card-foot-left' },
          provWrap,
          h('span', {}, `${agentsList.length} agent`),
          nickPill
        ),
        t.status === 'todo'
          ? h(
              'button',
              {
                type: 'button',
                class: 'card-quick-dispatch',
                title: i18n.tx(S.lang, 'Đẩy thẳng kèo này lên Chat AG ngay', 'Đẩy ngay lên Chat AG'),
                onclick: (e) => {
                  e.stopPropagation();
                  quickDispatchTaskOnBoard(t, e.currentTarget);
                },
              },
              i18n.tx(S.lang, 'Đẩy AG', 'Đẩy AG')
            )
          : h(
              'button',
              {
                type: 'button',
                class: 'card-open-hint card-open-btn',
                onclick: (e) => {
                  e.stopPropagation();
                  activateCard();
                },
              },
              i18n.tx(S.lang, 'Chi tiết', 'Chi tiết')
            )
      )
    );
  }

  async function quickChangeAgentNickOnBoard(taskId, agentIdx, nextNickId) {
    const S = store.state;
    const drawer = AGY.taskDrawer;
    const found = S.tasks.find((x) => x.id === taskId);
    if (!found || !Array.isArray(found.agents) || !found.agents[agentIdx]) return;
    const copy = JSON.parse(JSON.stringify(found));
    const targetAgent = copy.agents[agentIdx];
    targetAgent.nickId = nextNickId || null;
    const nextNick = store.findNick(nextNickId);
    const avail = store.nickAvailableModels(nextNick);
    if (!targetAgent.model || !avail.some((m) => m.id === targetAgent.model)) {
      targetAgent.model = store.defaultModelForNick(nextNickId);
    }
    try {
      const saved = await callBridge('saveTask', copy);
      if (AGY.app && typeof AGY.app.loadTasks === 'function') await AGY.app.loadTasks();
      if (S.current && S.current.id === saved.id && !S.dirty && drawer) {
        drawer.applySavedToCurrent(saved);
        drawer.fillDrawer();
      }
      const nv = nextNick ? store.cockpitNickView(nextNick) : null;
      toast(
        nv
          ? i18n.tx(
              S.lang,
              `Đã gán sang ${nv.primaryTitle} (${nv.planTier || nv.platformLabel}) · Model: ${store.displayName(targetAgent.model, nextNick)}`,
              `Đã đổi sang ${nv.primaryTitle}`
            )
          : i18n.tx(S.lang, 'Đã cập nhật Nick trên thẻ việc.', 'Đã cập nhật tài khoản.')
      );
    } catch (e) {
      toast(e.message || 'Không cập nhật được Nick');
    }
  }

  async function quickSetTaskStatusOnBoard(task, nextStatus, btn) {
    const S = store.state;
    const drawer = AGY.taskDrawer;
    if (!task || !task.id) return;
    if (btn) btn.disabled = true;
    try {
      const copy = JSON.parse(JSON.stringify(task));
      copy.status = nextStatus;
      const saved = await callBridge('saveTask', copy);
      if (AGY.app && typeof AGY.app.loadTasks === 'function') await AGY.app.loadTasks();
      if (S.current && S.current.id === saved.id && !S.dirty && drawer) {
        drawer.applySavedToCurrent(saved);
        drawer.fillDrawer();
      }
      toast(i18n.tx(S.lang, `Đã chuyển sang "${i18n.statusLabel(nextStatus, S.lang)}".`, `Đã chuyển trạng thái sang "${i18n.statusLabel(nextStatus, S.lang)}".`));
    } catch (e) {
      toast(e.message || 'Không đổi được trạng thái');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function quickCopyTaskPromptOnBoard(task, btn) {
    const S = store.state;
    if (!task) return;
    if (btn) btn.disabled = true;
    try {
      const promptText = await callBridge('taskPrompt', task);
      await writeClipboardReliable(promptText);
      toast(i18n.tx(S.lang, 'Đã copy prompt điều phối vào clipboard!', 'Đã sao chép prompt vào clipboard.'));
    } catch (e) {
      toast(e.message || 'Không copy được prompt');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function performAgDispatch(savedTask) {
    const S = store.state;
    const agDispatchFn = getBridgeFn('agDispatchChat');
    if (agDispatchFn) {
      const payload = { ...savedTask, autoLaunchSecondary: Boolean(S.autoLaunchSecondary) };
      const r = await agDispatchFn(payload);
      const secList =
        (r && Array.isArray(r.secondary) && r.secondary) ||
        (r && Array.isArray(r.secondarySessions) && r.secondarySessions) ||
        [];
      const anyPushed = Boolean((r && r.primary && r.primary.pushed) || (r && r.pushed) || secList.some((s) => s && s.pushed));
      if (anyPushed) {
        S.ag.connected = true;
        if (AGY.topbar) AGY.topbar.updateConnLabel();
      } else if (r && r.prompt) {
        await writeClipboardReliable(r.prompt).catch(() => {});
      }
      return r;
    }

    const prepFn = getBridgeFn('prepareDispatch');
    const prep = prepFn ? await prepFn(savedTask) : { prompt: await callBridge('taskPrompt', savedTask) };
    const text = prep && typeof prep.prompt === 'string' ? prep.prompt : String(prep || '');
    const runningTask = JSON.parse(JSON.stringify(savedTask));
    const wantsNewChat = runningTask.chatMode !== 'existing' && !runningTask.conversationId;

    let pushed = false;
    let errorMsg = null;
    if (wantsNewChat && S.ag.connected) {
      try {
        const r = await callBridge('agCreate', {
          title: `Việc: ${runningTask.title}`,
          model: 'gemini-4-hydrogen-high',
          prompt: text,
        });
        runningTask.conversationId = r.id;
        runningTask.chatMode = 'existing';
        pushed = true;
      } catch (err) {
        errorMsg = err.message;
        await writeClipboardReliable(text);
      }
    } else {
      await writeClipboardReliable(text);
    }
    runningTask.status = 'running';
    const updated = await callBridge('saveTask', runningTask);
    const mode = pushed ? 'new' : 'clipboard';
    return {
      ok: true,
      pushed,
      mode,
      conversationId: updated.conversationId || null,
      error: errorMsg,
      primary: {
        ok: pushed,
        pushed,
        mode,
        conversationId: updated.conversationId || null,
        error: errorMsg,
      },
      secondary: [],
      prompt: text,
      task: updated,
    };
  }

  function formatDispatchToast(res, winPlan, updatedTask, lang) {
    const primary =
      res && res.primary && typeof res.primary === 'object'
        ? res.primary
        : {
            ok: Boolean(res && res.pushed),
            pushed: Boolean(res && res.pushed),
            mode: (res && res.mode) || null,
            conversationId: (res && res.conversationId) || (updatedTask && updatedTask.conversationId) || null,
            error: (res && res.error) || null,
          };
    const secList =
      (res && Array.isArray(res.secondary) && res.secondary) ||
      (res && Array.isArray(res.secondarySessions) && res.secondarySessions) ||
      [];
    const pushedSec = secList.filter((s) => s && s.pushed);
    const failedSec = secList.filter((s) => s && !s.pushed);
    const secLabel = (s) => s.email || s.nickId || 'AG phụ';
    const pushedNames = pushedSec.map(secLabel).join(', ');
    const failedNames = failedSec
      .map((s) => (s.error ? `${secLabel(s)} (${s.error})` : secLabel(s)))
      .join(', ');
    const secCountExpected = Math.max(secList.length, (winPlan && winPlan.secondaryAgNicks && winPlan.secondaryAgNicks.length) || 0);
    const hasSecWin = Boolean((res && res.hasSecondaryWindow) || secCountExpected > 0);
    const hasPrimaryTarget = Boolean((winPlan && winPlan.acc1) || primary.pushed || primary.error);

    if (primary.pushed) {
      if (hasSecWin && pushedSec.length > 0 && failedSec.length === 0 && pushedSec.length >= secCountExpected) {
        return i18n.tx(
          lang,
          `Đã tự động đẩy song song cả cửa sổ chính lẫn ${pushedSec.length} cửa sổ AG phụ!`,
          `Đã đẩy song song cửa sổ chính và ${pushedSec.length} cửa sổ Antigravity phụ.`
        );
      }
      if (hasSecWin && pushedSec.length > 0 && failedSec.length > 0) {
        return i18n.tx(
          lang,
          `Đã đẩy cửa sổ chính + ${pushedSec.length} cửa sổ phụ (${pushedNames}); lỗi ở: ${failedNames} — dùng Mở cửa sổ riêng / Copy riêng AG #2.`,
          `Đã đẩy cửa sổ chính và ${pushedSec.length} cửa sổ phụ; lỗi ở: ${failedNames}.`
        );
      }
      if (hasSecWin && failedSec.length > 0) {
        return i18n.tx(
          lang,
          `Đã đẩy cửa sổ chính, nhưng cửa sổ phụ chưa đẩy được (${failedNames}) — bấm Mở cửa sổ riêng & Copy riêng AG #2.`,
          `Đã đẩy cửa sổ chính; cửa sổ phụ lỗi (${failedNames}).`
        );
      }
      if (hasSecWin) {
        return i18n.tx(
          lang,
          'Đã đẩy Acc #1 vào Chat AG chính! Bấm "Copy riêng AG #2" & mở cửa sổ riêng cho Acc #2 để chạy song song.',
          'Đã gửi Acc #1 vào Chat AG chính. Hãy mở cửa sổ riêng và bấm Copy riêng AG #2 cho tài khoản phụ.'
        );
      }
      const convShort = String(primary.conversationId || (updatedTask && updatedTask.conversationId) || '').slice(0, 8);
      return primary.mode === 'existing'
        ? i18n.tx(lang, `Đã đẩy thẳng prompt vào phiên chat AG hiện có (${convShort})!`, 'Đã gửi thẳng prompt vào cuộc trò chuyện Antigravity hiện có.')
        : i18n.tx(lang, 'Đã kích hoạt & đẩy thẳng cuộc chat mới vào Antigravity!', 'Đã đẩy thẳng công việc vào cuộc trò chuyện mới trong Antigravity.');
    }

    if (pushedSec.length > 0) {
      if (hasPrimaryTarget && primary.error) {
        const failTail = failedSec.length ? `; lỗi thêm ở: ${failedNames}` : '';
        return i18n.tx(
          lang,
          `Cửa sổ chính lỗi (${primary.error}), nhưng đã đẩy thành công ${pushedSec.length} cửa sổ AG phụ (${pushedNames})${failTail}!`,
          `Cửa sổ chính lỗi (${primary.error}); đã đẩy thành công ${pushedSec.length} cửa sổ phụ (${pushedNames})${failTail}.`
        );
      }
      if (failedSec.length > 0) {
        return i18n.tx(
          lang,
          `Đã đẩy ${pushedSec.length} cửa sổ AG phụ (${pushedNames}); chưa đẩy được: ${failedNames}.`,
          `Đã đẩy ${pushedSec.length} cửa sổ phụ (${pushedNames}); lỗi ở: ${failedNames}.`
        );
      }
      return i18n.tx(
        lang,
        `Đã tự bật & đẩy thẳng prompt vào ${pushedSec.length} cửa sổ Antigravity độc lập (${pushedNames})!`,
        `Đã tự bật và đẩy prompt vào ${pushedSec.length} cửa sổ Antigravity độc lập (${pushedNames}).`
      );
    }

    if (hasPrimaryTarget && primary.error) {
      const secErrPart = failedSec.length ? ` · Cửa sổ phụ lỗi: ${failedNames}` : '';
      return i18n.tx(
        lang,
        `Chưa đẩy được vào Chat AG chính (${primary.error})${secErrPart} — đã copy sẵn prompt vào clipboard.`,
        `Không đẩy được vào Chat AG chính (${primary.error})${secErrPart}; đã sao chép prompt vào clipboard.`
      );
    }

    if (!(winPlan && winPlan.acc1) && ((winPlan && winPlan.secondaryAgNicks && winPlan.secondaryAgNicks.length > 0) || failedSec.length > 0)) {
      if (failedSec.length > 0) {
        return i18n.tx(
          lang,
          `Cửa sổ phụ chưa đẩy được (${failedNames}) — đã copy sẵn prompt, hãy bấm Mở cửa sổ riêng & Copy riêng AG #2!`,
          `Cửa sổ phụ lỗi (${failedNames}) — đã copy prompt, hãy mở cửa sổ riêng và dán chạy.`
        );
      }
      return i18n.tx(
        lang,
        'Việc dùng cửa sổ Antigravity cô lập — đã copy sẵn prompt, hãy mở cửa sổ riêng & bấm "Copy riêng AG #2" để dán chạy!',
        'Công việc gắn cửa sổ Antigravity cô lập — hãy mở cửa sổ riêng và dán prompt để chạy.'
      );
    }

    return updatedTask && updatedTask.conversationId
      ? i18n.tx(lang, `Chưa nối được AG Daemon — đã copy sẵn prompt cho phiên chat (${updatedTask.conversationId.slice(0, 8)}).`, 'Đã copy prompt cho cuộc trò chuyện đã chọn.')
      : i18n.tx(lang, 'Antigravity chưa mở kết nối trực tiếp — đã copy sẵn prompt vào clipboard và chuyển sang Đang cày.', 'Đã sao chép prompt vào clipboard và chuyển công việc sang trạng thái Đang chạy.');
  }

  async function quickDispatchTaskOnBoard(task, btn) {
    const S = store.state;
    const drawer = AGY.taskDrawer;
    if (!task || S.dispatching) return;
    S.dispatching = true;
    if (btn) btn.disabled = true;
    try {
      const prepared = JSON.parse(JSON.stringify(task));
      if (drawer) drawer.ensureAgentNickDefaults(prepared);
      const v = await callBridge('validateTask', prepared);
      if (v && !v.ok) {
        toast((v.errors && v.errors[0]) || i18n.tx(S.lang, 'Kiểm tra lại Nick / Mục tiêu của việc này trước khi đẩy.', 'Thông tin việc chưa hợp lệ.'));
        if (drawer) drawer.openDrawer(task.id);
        return;
      }
      const saved = await callBridge('saveTask', prepared);
      const res = await performAgDispatch(saved);
      const winPlan = store.planTaskAgWindows(saved);
      if (AGY.app) {
        await AGY.app.loadNickCatalog();
        await AGY.app.loadTasks();
        await AGY.app.loadAgConversations(saved.project);
        AGY.app.syncAllViews();
      }
      toast(formatDispatchToast(res, winPlan, (res && res.task) || saved, S.lang));
    } catch (e) {
      toast(e.message || 'Không đẩy được việc vào Chat AG');
    } finally {
      S.dispatching = false;
      if (btn) btn.disabled = false;
    }
  }

  function buildInlineQueueNickSelect(agent, taskId, agentIdx) {
    const S = store.state;
    const allViews = S.nicks.map(store.cockpitNickView);
    const readyViews = allViews.filter((v) => v.canAssignTask);
    const sel = h('select', {
      class: 'q-nick-select',
      'aria-label': 'Đổi nhanh Nick sẵn sàng cho Agent',
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => {
        e.stopPropagation();
        quickChangeAgentNickOnBoard(taskId, agentIdx, e.target.value);
      },
    });

    sel.append(h('option', { value: '' }, i18n.tx(S.lang, '— Chọn Nick sẵn sàng —', '— Chọn tài khoản —')));
    readyViews.forEach((v) => {
      const tierPart = v.planTier ? ` · ${v.planTier}` : '';
      sel.append(h('option', { value: v.nick.id }, `${v.primaryTitle}${tierPart} · ${v.readyQuotaPct}%`));
    });

    if (agent.nickId && !readyViews.some((v) => v.nick.id === agent.nickId)) {
      const curNick = store.findNick(agent.nickId);
      const cv = curNick ? store.cockpitNickView(curNick) : null;
      const warnLbl = cv
        ? `[${cv.readyState === 'needs_verification' ? 'Cần xác minh' : 'Hết lượt 0%'}] ${cv.primaryTitle}`
        : `[Cần kiểm tra] ${agent.nickId}`;
      sel.append(h('option', { value: agent.nickId }, warnLbl));
    }
    sel.value = agent.nickId || '';
    return sel;
  }

  function expandedTaskCard(t) {
    const S = store.state;
    const drawer = AGY.taskDrawer;
    const accountsView = AGY.accountsView;
    const agentsList = Array.isArray(t.agents) ? t.agents : [];
    const hasAlert = taskHasNickIssue(t);
    const dualInfo = store.analyzeTaskGoogleAccounts(t);
    const hasSecondaryAg = dualInfo.hasDualGoogle || dualInfo.secondaryAgNicks.length > 0;
    const titleText = t.title || i18n.tx(S.lang, 'Việc chưa đặt tên', '(chưa đặt tên)');
    const convMatch = t.conversationId ? S.agConvs.find((c) => c.convId === t.conversationId) : null;
    const chatTargetLabel = t.conversationId
      ? `Chat hiện có: ${convMatch ? convMatch.title : t.conversationId.slice(0, 8)}`
      : i18n.tx(S.lang, 'Chat mới trong AG', 'Tạo chat mới AG');

    const openThisTask = (e) => {
      if (e) e.stopPropagation();
      if (drawer && !drawer.confirmDiscardIfDirty()) return;
      if (drawer) drawer.openDrawer(t.id);
    };

    const agentRows = agentsList.map((a, idx) => {
      const nick = store.findNick(a.nickId);
      const nv = nick ? store.cockpitNickView(nick) : null;
      const pKey = store.agentProviderAttr(a);
      const dot = h('span', { class: `prov-dot p-${pKey}`, 'data-provider': pKey, 'aria-hidden': 'true' });
      const autoName = `${store.providerOf(a.model || '') || 'agent'}-${idx + 1}`;
      const handleText = `@${a.name || autoName}`;
      const modelLabel = a.model ? store.displayName(a.model, nick) : i18n.tx(S.lang, 'Chưa chọn model', 'Chưa chọn model');
      const emailLabel = nv ? nv.email || nv.primaryTitle : i18n.tx(S.lang, 'Chưa gán email nick', 'Chưa gán nick');
      const liveStatus = AGY.agentTile ? AGY.agentTile.resolveAgentLiveStatus(t, a, autoName) : null;
      const liveBadge =
        liveStatus === 'working'
          ? h('span', { class: 'agent-live-badge working' }, 'Đang chạy')
          : liveStatus === 'done'
          ? h('span', { class: 'agent-live-badge done' }, 'Xong')
          : liveStatus === 'error'
          ? h('span', { class: 'agent-live-badge error' }, 'Lỗi')
          : null;

      let pctState = '';
      let pctText = '—';
      if (nv) {
        if (nv.readyState === 'needs_verification') {
          pctState = 'bad';
          pctText = 'Xác minh';
        } else if (nv.readyQuotaPct <= 0 || nv.readyState === 'exhausted') {
          pctState = 'bad';
          pctText = '0%';
        } else if (nv.readyQuotaPct < 25) {
          pctState = 'warn';
          pctText = `${nv.readyQuotaPct}%`;
        } else {
          pctText = `${nv.readyQuotaPct}%`;
        }
      } else {
        pctState = 'bad';
        pctText = 'Chưa gán';
      }

      return h(
        'div',
        { class: 'q-agent-row' },
        h(
          'div',
          { class: 'q-agent-ident' },
          dot,
          h('span', { class: 'q-agent-handle' }, handleText),
          liveBadge,
          h('span', { class: 'q-agent-email', title: emailLabel }, emailLabel),
          h('span', { class: 'q-agent-model', title: modelLabel }, modelLabel)
        ),
        h(
          'div',
          { class: 'q-agent-controls' },
          nv && nv.planTier ? planBadgeEl(nv.planTier) : null,
          buildInlineQueueNickSelect(a, t.id, idx),
          h('span', { class: `q-agent-pct ${pctState}`.trim() }, pctText)
        )
      );
    });

    const dispatchBtn = h('button', { type: 'button', class: 'btn primary small q-dispatch-cta' });
    setBtnContent(dispatchBtn, 'bolt', i18n.tx(S.lang, 'Đẩy thẳng Chat AG', 'Đẩy thẳng Chat AG'));
    dispatchBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      quickDispatchTaskOnBoard(t, dispatchBtn);
    });

    let copyAg2CardBtn = null;
    let openAg2CardBtn = null;
    if (hasSecondaryAg) {
      const sec0 = dualInfo.secondaryAgNicks[0] || null;
      const secLabel = sec0 ? store.cockpitNickView(sec0).primaryTitle : 'AG #2';
      copyAg2CardBtn = h('button', {
        type: 'button',
        class: 'btn small q-ag2-btn',
        title: i18n.tx(
          S.lang,
          `Copy phần prompt dành riêng cho cửa sổ Google phụ (${secLabel})`,
          `Copy prompt riêng cho cửa sổ Google phụ (${secLabel})`
        ),
      });
      setBtnContent(copyAg2CardBtn, 'copy', 'Copy riêng AG #2');
      copyAg2CardBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (drawer) drawer.copySecondaryAgPromptForTask(t, null, copyAg2CardBtn);
      });

      if (sec0) {
        openAg2CardBtn = h('button', {
          type: 'button',
          class: 'btn ghost small',
          title: i18n.tx(S.lang, `Mở cửa sổ riêng cho ${secLabel}`, `Mở cửa sổ riêng ${secLabel}`),
        });
        setBtnContent(openAg2CardBtn, 'external', 'Mở AG #2');
        openAg2CardBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (accountsView) accountsView.handleOpenNick(sec0, openAg2CardBtn);
        });
      }
    }

    const copyBtn = h('button', { type: 'button', class: 'btn small' });
    setBtnContent(copyBtn, 'copy', 'Copy prompt');
    copyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      quickCopyTaskPromptOnBoard(t, copyBtn);
    });

    const editBtn = h('button', { type: 'button', class: 'btn small' });
    setBtnContent(editBtn, 'sliders', 'Sửa chi tiết');
    editBtn.addEventListener('click', openThisTask);

    const nextStatus = t.status === 'todo' ? 'running' : t.status === 'running' ? 'done' : 'todo';
    const nextStatusText =
      t.status === 'todo'
        ? i18n.tx(S.lang, 'Sang Đang cày', 'Chuyển Đang chạy')
        : t.status === 'running'
        ? i18n.tx(S.lang, 'Chốt xong', 'Đánh dấu xong')
        : i18n.tx(S.lang, 'Về Hàng đợi', 'Về Hàng đợi');
    const statusBtn = h('button', { type: 'button', class: 'btn ghost small' });
    setBtnContent(statusBtn, t.status === 'running' ? 'check' : 'refresh', nextStatusText);
    statusBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      quickSetTaskStatusOnBoard(t, nextStatus, statusBtn);
    });

    return h(
      'div',
      {
        class: `card card-expanded ${S.current && S.current.id === t.id ? 'selected' : ''} ${hasAlert ? 'has-nick-alert' : ''}`.trim(),
        'data-task-id': t.id || '',
      },
      h(
        'div',
        { class: 'q-card-tier-top' },
        h(
          'div',
          { class: 'card-top' },
          h(
            'span',
            { class: 'row wrap-row' },
            h('span', { class: 'card-status-dot', 'aria-hidden': 'true' }),
            h('span', { class: 'card-tag' }, i18n.statusLabel(t.status, S.lang)),
            h('span', { class: 'q-chat-pill', title: chatTargetLabel }, chatTargetLabel),
            dualInfo.hasDualGoogle
              ? h('span', { class: 'q-dual-pill' }, i18n.tx(S.lang, 'Ghép 2 nick Google', '2 tài khoản Google'))
              : null
          ),
          h('span', { class: 'card-time' }, i18n.fmtTime(t.updatedAt))
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'card-title card-title-btn',
            onclick: openThisTask,
          },
          titleText
        ),
        h(
          'div',
          { class: 'card-goal-preview' },
          t.goal || i18n.tx(S.lang, 'Chưa nhập mục tiêu chi tiết — bấm "Sửa chi tiết" để bổ sung yêu cầu đầu ra.', 'Chưa có mô tả mục tiêu chi tiết.')
        ),
        renderSecondarySessionsStrip(t),
        hasAlert
          ? h(
              'div',
              { class: 'card-alert-bar' },
              iconSvg('alert'),
              h(
                'span',
                {},
                i18n.tx(
                  S.lang,
                  'Có Agent đang gắn vào Nick hết lượt 0% hoặc Cần xác minh — đổi nhanh Nick sẵn sàng bên dưới trước khi đẩy!',
                  'Có Agent gắn với tài khoản hết hạn mức 0% hoặc cần xác minh — hãy chọn tài khoản sẵn sàng bên dưới.'
                )
              )
            )
          : null,
        agentRows.length
          ? h('div', { class: 'q-agents-list' }, ...agentRows)
          : h('div', { class: 'muted small' }, i18n.tx(S.lang, 'Chưa cấu hình Agent cho việc này.', 'Chưa có Agent nào.'))
      ),
      h(
        'div',
        { class: 'q-actions' },
        h('div', { class: 'q-actions-left' }, dispatchBtn, copyAg2CardBtn, openAg2CardBtn, copyBtn),
        h('div', { class: 'q-actions-right' }, editBtn, statusBtn)
      )
    );
  }

  function renderBoard() {
    const S = store.state;
    renderBoardStatsOnly();

    const qLower = S.boardSearch.trim().toLowerCase();
    const visibleTasks = S.tasks.filter((t) => taskMatchesBoardSearch(t, qLower));
    const todoAll = visibleTasks.filter((t) => t.status === 'todo');
    const runningAll = visibleTasks.filter((t) => t.status === 'running');
    const doneAll = visibleTasks.filter((t) => t.status === 'done');

    updateStagePillContent('#stage-pill-all', 'Tất cả (3 cột)', visibleTasks.length, S.boardStage === 'all');
    updateStagePillContent('#stage-pill-todo', 'Hàng đợi', todoAll.length, S.boardStage === 'todo');
    updateStagePillContent('#stage-pill-running', i18n.tx(S.lang, 'Đang cày', 'Đang chạy'), runningAll.length, S.boardStage === 'running');
    updateStagePillContent('#stage-pill-done', i18n.tx(S.lang, 'Đã chốt', 'Hoàn thành'), doneAll.length, S.boardStage === 'done');

    document.querySelectorAll('[data-board-layout]').forEach((b) => {
      const isColumnsActive =
        b.dataset.boardLayout === 'columns' && S.boardLayout === 'columns' && S.boardStage === 'all';
      const isOtherActive = b.dataset.boardLayout !== 'columns' && S.boardLayout === b.dataset.boardLayout;
      b.classList.toggle('active', isColumnsActive || isOtherActive);
    });

    const canvas = $('#board-canvas');
    const isSingleStage = S.boardStage !== 'all';
    const isFlexibleCards = isSingleStage || S.boardLayout === 'grid' || S.boardLayout === 'list';

    if (canvas) {
      canvas.classList.toggle('is-single-stage', isSingleStage);
      canvas.classList.toggle('mode-columns', S.boardLayout === 'columns' && !isSingleStage);
      canvas.classList.toggle('mode-grid', S.boardLayout === 'grid');
      canvas.classList.toggle('mode-list', S.boardLayout === 'list');
    }

    const hintEl = $('#board-hint');
    if (hintEl) {
      if (S.boardStage === 'todo') {
        hintEl.textContent = i18n.tx(
          S.lang,
          'Đang mở rộng Hàng đợi điều phối: đổi nhanh Nick sẵn sàng theo Gói ngay trên thẻ hoặc bấm "Đẩy thẳng Chat AG" để chạy tức thì.',
          'Chế độ Hàng đợi mở rộng: đổi nhanh tài khoản thực thi hoặc đẩy thẳng công việc vào khung chat Antigravity.'
        );
      } else if (isSingleStage) {
        const stLbl = i18n.statusLabel(S.boardStage, S.lang);
        hintEl.textContent = i18n.tx(
          S.lang,
          `Đang phóng rộng khoang "${stLbl}" — bấm lại tiêu đề cột hoặc "Tất cả (3 cột)" để thu về 3 khoang.`,
          `Đang phóng rộng "${stLbl}" — bấm lại tiêu đề cột để thu về chế độ 3 cột.`
        );
      } else {
        hintEl.textContent = i18n.tx(
          S.lang,
          'Bấm vào tab hoặc tiêu đề cột "Hàng đợi" để bung rộng thanh điều phối nhanh (đổi Nick tại chỗ, Đẩy thẳng Chat AG).',
          'Bấm tiêu đề cột "Hàng đợi" để mở chế độ điều phối trực tiếp trên từng thẻ.'
        );
      }
    }

    const byStatus = { todo: todoAll, running: runningAll, done: doneAll };
    document.querySelectorAll('.col').forEach((col) => {
      const st = col.dataset.status;
      const shouldShow = S.boardStage === 'all' || S.boardStage === st;
      col.hidden = !shouldShow;
      col.classList.toggle('is-focused-col', isSingleStage && S.boardStage === st);

      const items = byStatus[st] || [];
      col.querySelector('.count').textContent = String(items.length);
      const hintBadge = col.querySelector('[data-col-hint]');
      if (hintBadge) {
        hintBadge.textContent = isSingleStage && S.boardStage === st ? 'Thu về 3 cột' : 'Phóng rộng';
      }

      const body = col.querySelector('.col-body');
      body.classList.toggle('is-flexible-body', isFlexibleCards);
      const emptyMsg = qLower
        ? i18n.tx(S.lang, 'Không có việc nào khớp từ khoá lọc.', 'Không tìm thấy công việc phù hợp.')
        : st === 'todo'
        ? i18n.tx(S.lang, 'Hàng đợi đang trống. Bấm "Lên kèo mới" góc trên để tạo việc mới.', 'Chưa có công việc nào trong Hàng đợi.')
        : st === 'running'
        ? i18n.tx(S.lang, 'Chưa có đội Agent nào đang chạy.', 'Chưa có công việc đang chạy.')
        : i18n.tx(S.lang, 'Chưa chốt xong việc nào.', 'Chưa có công việc hoàn thành.');

      setChildren(
        body,
        ...(items.length
          ? items.map((t) => (isFlexibleCards ? expandedTaskCard(t) : compactTaskCard(t)))
          : [h('div', { class: 'empty-col' }, emptyMsg)])
      );
    });
  }

  function setBoardStage(stage) {
    const valid = ['all', 'todo', 'running', 'done'];
    store.state.boardStage = valid.includes(stage) ? stage : 'all';
    renderBoard();
  }

  function toggleColumnStage(st) {
    store.state.boardStage = store.state.boardStage === st ? 'all' : st;
    renderBoard();
  }

  function setBoardLayout(layout) {
    const valid = ['columns', 'grid', 'list'];
    const next = valid.includes(layout) ? layout : 'columns';
    store.state.boardLayout = next;
    if (next === 'columns' && store.state.boardStage !== 'all') {
      store.state.boardStage = 'all';
    }
    renderBoard();
  }

  function initBoardControls() {
    document.querySelectorAll('[data-board-stage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetStage = btn.dataset.boardStage || 'all';
        if (targetStage !== 'all' && store.state.boardStage === targetStage) {
          setBoardStage('all');
        } else {
          setBoardStage(targetStage);
        }
      });
    });

    document.querySelectorAll('[data-board-layout]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setBoardLayout(btn.dataset.boardLayout || 'columns');
      });
    });

    document.querySelectorAll('[data-col-toggle]').forEach((head) => {
      const st = head.dataset.colToggle;
      head.addEventListener('click', () => toggleColumnStage(st));
      head.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleColumnStage(st);
        }
      });
    });

    const searchInput = $('#board-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        store.state.boardSearch = e.target.value || '';
        renderBoard();
      });
    }
  }

  const api = {
    renderBoardStatsOnly,
    renderBoard,
    compactTaskCard,
    expandedTaskCard,
    setBoardStage,
    toggleColumnStage,
    setBoardLayout,
    initBoardControls,
    quickChangeAgentNickOnBoard,
    quickSetTaskStatusOnBoard,
    quickCopyTaskPromptOnBoard,
    quickDispatchTaskOnBoard,
    performAgDispatch,
    formatDispatchToast,
  };

  AGY.boardView = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
