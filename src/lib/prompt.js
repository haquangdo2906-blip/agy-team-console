'use strict';

const store = require('./store');

function nickMatchesId(nick, nickId) {
  if (!nick || typeof nick !== 'object' || !nickId) return false;
  const target = String(nickId).trim();
  if (!target) return false;
  if (String(nick.id || '').trim() === target) return true;
  if (Array.isArray(nick.aliasIds) && nick.aliasIds.some((al) => String(al || '').trim() === target)) {
    return true;
  }
  return false;
}

function findNick(nickCatalogOrMap, nickId) {
  if (!nickId || !nickCatalogOrMap) return null;
  const key = String(nickId).trim();
  if (!key) return null;
  if (nickCatalogOrMap instanceof Map) {
    if (nickCatalogOrMap.has(key)) return nickCatalogOrMap.get(key) || null;
    for (const n of nickCatalogOrMap.values()) {
      if (nickMatchesId(n, key)) return n;
    }
    return null;
  }
  if (Array.isArray(nickCatalogOrMap)) {
    const exact = nickCatalogOrMap.find((n) => n && String(n.id || '').trim() === key);
    if (exact) return exact;
    return nickCatalogOrMap.find((n) => nickMatchesId(n, key)) || null;
  }
  if (typeof nickCatalogOrMap === 'object') {
    if (Object.prototype.hasOwnProperty.call(nickCatalogOrMap, key)) return nickCatalogOrMap[key] || null;
    for (const n of Object.values(nickCatalogOrMap)) {
      if (nickMatchesId(n, key)) return n;
    }
    return null;
  }
  return null;
}

function canonicalAgAccountKey(nick) {
  if (!nick || typeof nick !== 'object') return '';
  if (nick.cockpitAccountId && String(nick.cockpitAccountId).trim()) {
    return `ck:${String(nick.cockpitAccountId).trim()}`;
  }
  return `id:${String(nick.id || '').trim()}`;
}

function isAgOauthWindowNick(nick) {
  if (!nick || typeof nick !== 'object') return false;
  const mode = String(nick.authMode || '').trim();
  if (mode === 'ag-adc' || mode === 'codex-default' || mode === 'codex-home' || mode === 'ag-windows-user') {
    return false;
  }
  if (mode === 'ag-default' || mode === 'ag-profile') return true;
  if (nick.id && /^ag-ck-/i.test(String(nick.id))) return true;
  const prov = String(nick.provider || '').trim().toLowerCase();
  return prov === 'antigravity' || prov === 'gemini' || prov === 'claude';
}

function canUsePrimarySwarmWindow(nick) {
  if (!nick || typeof nick !== 'object') return false;
  if (nick.isCurrent === true) return true;
  if (String(nick.id || '').trim() === 'ag-default') return true;
  return Boolean(nick.canSwitchAndPin && nick.cockpitAccountId);
}

function planFromResolvedPairs(resolvedPairs = []) {
  const orderedOauthNicks = [];
  const distinctAgNickIds = new Set();
  const seenAccountKeys = new Set();
  for (const pair of Array.isArray(resolvedPairs) ? resolvedPairs : []) {
    const nick = pair && pair.nick ? pair.nick : null;
    if (!isAgOauthWindowNick(nick)) continue;
    const id = String(nick.id || '').trim();
    const acctKey = canonicalAgAccountKey(nick);
    if (!id || !acctKey || seenAccountKeys.has(acctKey)) continue;
    seenAccountKeys.add(acctKey);
    distinctAgNickIds.add(id);
    orderedOauthNicks.push(nick);
  }

  if (orderedOauthNicks.length === 0) {
    return { primarySwarmNickId: null, isolatedWindowNickIds: [], distinctAgNickIds };
  }

  const eligiblePrimary = orderedOauthNicks.filter((n) => canUsePrimarySwarmWindow(n));
  const primaryNick =
    eligiblePrimary.find((n) => n.isCurrent === true) ||
    eligiblePrimary.find((n) => String(n.id).trim() === 'ag-default') ||
    eligiblePrimary[0] ||
    null;

  const primarySwarmNickId = primaryNick ? String(primaryNick.id).trim() : null;
  const isolatedWindowNickIds = orderedOauthNicks
    .map((n) => String(n.id).trim())
    .filter((id) => id !== primarySwarmNickId);

  return {
    primarySwarmNickId,
    isolatedWindowNickIds,
    distinctAgNickIds,
  };
}

function planTaskAgExecution(task, nickCatalogOrMap = null) {
  const agents = Array.isArray(task)
    ? task
    : Array.isArray(task && task.agents)
    ? task.agents
    : [];
  const resolvedPairs = agents.map((a) => ({
    agent: a,
    nick: a && a.nickId ? findNick(nickCatalogOrMap, a.nickId) : null,
  }));
  const plan = planFromResolvedPairs(resolvedPairs);
  return {
    primarySwarmNickId: plan.primarySwarmNickId,
    isolatedWindowNickIds: plan.isolatedWindowNickIds,
  };
}

function resolveNickProfileDirHint(nick) {
  if (!nick || typeof nick !== 'object') return null;
  if (typeof nick.profileDir === 'string' && nick.profileDir.trim()) {
    return nick.profileDir.trim();
  }
  const mode = String(nick.authMode || '').trim();
  const id = typeof nick.id === 'string' ? nick.id.trim() : '';
  if (id && (mode === 'ag-profile' || mode === 'codex-home' || mode === 'ag-adc' || /^ag-ck-/i.test(id))) {
    try {
      return store.nickProfileDir(id);
    } catch {
      return null;
    }
  }
  return null;
}

function launchMechanismForNick(nickOrMode, context = {}) {
  const isObj = Boolean(nickOrMode && typeof nickOrMode === 'object');
  const authMode = isObj ? nickOrMode.authMode || 'ag-default' : String(nickOrMode || 'ag-default');
  if (authMode === 'codex-default') return 'codex_cli_default';
  if (authMode === 'codex-home') return 'codex_cli_isolated';
  if (authMode === 'ag-adc') return 'agy_adc_isolated';

  const ctx = context && typeof context === 'object' ? context : {};
  const nickId = isObj && nickOrMode.id ? String(nickOrMode.id).trim() : '';
  const isAgProfileOrCk = authMode === 'ag-profile' || /^ag-ck-/i.test(nickId);

  let activePlan = null;
  if (ctx.primarySwarmNickId !== undefined || Array.isArray(ctx.isolatedWindowNickIds)) {
    activePlan = {
      primarySwarmNickId: ctx.primarySwarmNickId || null,
      isolatedSet: new Set(Array.isArray(ctx.isolatedWindowNickIds) ? ctx.isolatedWindowNickIds : []),
    };
  } else if (Array.isArray(ctx.resolvedPairs)) {
    const built = planFromResolvedPairs(ctx.resolvedPairs);
    activePlan = {
      primarySwarmNickId: built.primarySwarmNickId,
      isolatedSet: new Set(built.isolatedWindowNickIds),
    };
  }

  if (activePlan) {
    if (nickId && activePlan.isolatedSet.has(nickId)) return 'ag_isolated_instance';
    if (nickId && activePlan.primarySwarmNickId && nickId === activePlan.primarySwarmNickId) {
      return 'swarm_worker';
    }
    if (isObj && isAgProfileOrCk && !canUsePrimarySwarmWindow(nickOrMode)) {
      return 'ag_isolated_instance';
    }
  }

  let distinctCount = null;
  if (ctx.distinctAgNickIds instanceof Set) {
    distinctCount = ctx.distinctAgNickIds.size;
  } else if (Array.isArray(ctx.distinctAgNickIds)) {
    distinctCount = new Set(ctx.distinctAgNickIds.filter(Boolean)).size;
  } else if (typeof ctx.distinctAgCount === 'number' && Number.isFinite(ctx.distinctAgCount)) {
    distinctCount = ctx.distinctAgCount;
  }

  if (distinctCount !== null) {
    if (isObj && isAgProfileOrCk && !canUsePrimarySwarmWindow(nickOrMode)) {
      return 'ag_isolated_instance';
    }
    if (distinctCount === 1) return 'swarm_worker';
    if (distinctCount >= 2) {
      const hasCurrentAg = Boolean(ctx.hasCurrentAg);
      if (isObj && nickOrMode.isCurrent === true) return 'swarm_worker';
      if (isObj && !hasCurrentAg && nickId === 'ag-default') return 'swarm_worker';
      if (isAgProfileOrCk) return 'ag_isolated_instance';
      return 'swarm_worker';
    }
  }

  if (isAgProfileOrCk) {
    if (isObj && canUsePrimarySwarmWindow(nickOrMode)) {
      return 'swarm_worker';
    }
    return 'ag_isolated_instance';
  }
  return 'swarm_worker';
}

function formatNickLabelWithEmail(nick) {
  if (!nick) return '';
  const label = String(nick.label || nick.id || '').trim();
  const email = nick.email ? String(nick.email).trim() : '';
  if (email && !label.includes(email)) {
    return `${label} <${email}>`;
  }
  return label;
}

function buildNickExecLine(agent, nick, context = {}) {
  const mode = nick.authMode || 'ag-default';
  const mech = launchMechanismForNick(nick, context);
  const display = formatNickLabelWithEmail(nick);
  const profileDir = resolveNickProfileDirHint(nick) || '';
  if (mech === 'codex_cli_default') {
    const emailHint = nick.email ? ` · tài khoản \`${nick.email}\`` : '';
    return `- @${agent.name} (\`launchMechanism: "${mech}"\`, \`codex-default\`): KHÔNG gọi \`swarm add\` bằng model của phiên chính; chạy \`codex exec -m "${agent.model}"\` (dùng phiên GPT · Codex mặc định \`~/.codex\`${emailHint}) trên worktree/nhánh riêng \`feat/${agent.name}\`.`;
  }
  if (mech === 'codex_cli_isolated') {
    const emailHint = nick.email ? ` · tài khoản \`${nick.email}\`` : '';
    return `- @${agent.name} (\`launchMechanism: "${mech}"\`, \`codex-home\`): KHÔNG gọi \`swarm add\` bằng model của phiên chính; chạy \`codex exec -m "${agent.model}"\` với biến môi trường cô lập \`CODEX_HOME="${profileDir}"\`${emailHint} trên worktree/nhánh riêng \`feat/${agent.name}\`.`;
  }
  if (mech === 'agy_adc_isolated') {
    return `- @${agent.name} (\`launchMechanism: "${mech}"\`, \`ag-adc\`): KHÔNG gọi \`swarm add\` bằng phiên OAuth chính; chạy \`agy -p\` với biến môi trường cô lập \`CLOUDSDK_CONFIG="${profileDir}"\`, \`AGY_ADC_AUTH="true"\`, \`GOOGLE_CLOUD_QUOTA_PROJECT="${nick.gcpProject || ''}"\` và \`--model "${agent.model}"\` trên worktree/nhánh riêng \`feat/${agent.name}\`.`;
  }
  if (mech === 'ag_isolated_instance') {
    return `- @${agent.name} (\`launchMechanism: "${mech}"\`, \`ag-profile\`): phần việc của cửa sổ Antigravity độc lập "${display}" (\`--user-data-dir "${profileDir}"\`) pin \`model: "${agent.model}"\` trên nhánh \`feat/${agent.name}\` (chạy song song ở cửa sổ Antigravity #2 rồi ghép nhánh vào \`integration\`, KHÔNG tự ý chuyển sang phiên OAuth của Acc #1).`;
  }
  const agEmailHint = nick.email ? ` (phiên tài khoản kích hoạt: \`${nick.email}\`)` : '';
  return `- @${agent.name} (\`launchMechanism: "${mech}"\`, \`${mode}\`): gọi \`swarm add\` worker \`@${agent.name}\` pin \`model: "${agent.model}"\`${agEmailHint}.`;
}

function buildExecutionManifest(task, resolvedPairs, context = {}) {
  return {
    project: task.project || '',
    targetConversationId: task.conversationId || null,
    chatMode: task.chatMode || (task.conversationId ? 'existing' : 'new'),
    agents: resolvedPairs.map(({ agent: a, nick }) => {
      const authMode = (nick && nick.authMode) || null;
      return {
        name: a.name,
        nickId: (nick && nick.id) || a.nickId || null,
        ...(nick && nick.email ? { email: nick.email } : {}),
        provider: (nick && nick.provider) || null,
        authMode,
        launchMechanism: nick ? launchMechanismForNick(nick, context) : launchMechanismForNick(authMode, context),
        profileDir: resolveNickProfileDirHint(nick),
        gcpProject: (nick && nick.gcpProject) || null,
        model: a.model,
        branch: `feat/${a.name}`,
      };
    }),
  };
}

function buildTaskPrompt(task, modelsPath, nickCatalogOrMap = null) {
  const safeTitle = (task && task.title) || 'Việc mới';
  const lines = [`Dùng /swarm cho việc "${safeTitle}".`, `Project: \`${task.project || ''}\``];
  if (task && task.conversationId) {
    lines.push(`Phiên chat Antigravity: \`${task.conversationId}\` (tiếp tục hội thoại hiện có)`);
  }
  if (task.goal) lines.push(`Mục tiêu: ${task.goal}`);
  lines.push('', 'Agent (chạy song song đúng cơ chế `launchMechanism` và đúng model của từng agent):');

  const resolvedPairs = (Array.isArray(task.agents) ? task.agents : []).map((a) => ({
    agent: a,
    nick: a && a.nickId ? findNick(nickCatalogOrMap, a.nickId) : null,
  }));
  const agContext = planFromResolvedPairs(resolvedPairs);

  resolvedPairs.forEach(({ agent: a, nick }) => {
    const missionText = a.mission || task.goal || 'Thực hiện phần việc được phân công';
    if (nick) {
      const mech = launchMechanismForNick(nick, agContext);
      lines.push(`- @${a.name} · [Nick: ${formatNickLabelWithEmail(nick)} (\`${nick.id}\`, ${nick.authMode}, ${mech})] · \`${a.model}\` — ${missionText}`);
    } else {
      lines.push(`- @${a.name} · \`${a.model}\` — ${missionText}`);
    }
  });

  const manifest = buildExecutionManifest(task, resolvedPairs, agContext);
  lines.push('', 'AGY_EXECUTION_MANIFEST:', '```json', JSON.stringify(manifest, null, 2), '```');

  const pinnedPairs = resolvedPairs.filter((p) => Boolean(p.nick));
  if (pinnedPairs.length) {
    lines.push('', 'Thực thi theo `launchMechanism` của từng Nick đã ghim (chạy song song):');
    pinnedPairs.forEach(({ agent, nick }) => {
      lines.push(buildNickExecLine(agent, nick, agContext));
    });
    lines.push(
      '- QUY TẮC CỨNG: Tuyệt đối KHÔNG tự ý đổi sang nick hay model khác nếu nick được chỉ định lỗi xác thực hoặc hết lượt — phải dừng và báo ngay trong chat Antigravity.'
    );
  }

  lines.push(
    '',
    'Kiểm tra Pre-flight bắt buộc (chỉ đọc, thực hiện TRƯỚC khi tạo worktree hoặc khởi chạy worker):',
    `- Xác minh thư mục project \`${task.project || ''}\` tồn tại thực tế và là thư mục hợp lệ.`,
    '- Đối chiếu từng agent trong `AGY_EXECUTION_MANIFEST`:',
    '  - `ag-default` hoặc nick Antigravity được kích hoạt qua Cockpit Tools (`launchMechanism: "swarm_worker"`): kiểm tra model khả dụng trong `swarm models` và đúng phiên đăng nhập hợp lệ.',
    '  - `codex-default` (`launchMechanism: "codex_cli_default"`, `provider: "gpt"`): kiểm tra chỉ-đọc `codex login status` trên phiên `~/.codex` mặc định xác nhận đã đăng nhập.',
    '  - `codex-home` (`launchMechanism: "codex_cli_isolated"`, `provider: "gpt"`): kiểm tra chỉ-đọc `codex login status` với `CODEX_HOME="<profileDir>"` xác nhận đã đăng nhập.',
    '  - `ag-adc` (`launchMechanism: "agy_adc_isolated"`): xác nhận có `application_default_credentials.json` trong `profileDir` và đúng `gcpProject`.',
    '  - `ag-profile` (`launchMechanism: "ag_isolated_instance"`): phần việc thuộc cửa sổ Antigravity #2 độc lập — giữ nguyên nhánh `feat/<tên agent>` cho cửa sổ Antigravity #2 thực thi song song.',
    '- Nếu thư mục project không hợp lệ, hoặc BẤT KỲ nick/model nào lệch trạng thái đăng nhập/active hay hết lượt: DỪNG NGAY LẬP TỨC, tuyệt đối không đổi sang nick/model khác và báo lỗi rõ ràng trong chat này.',
    '',
    'Cách làm:',
    `1. Kiểm tra \`swarm models\`; nếu model nào hết lượt thì báo tao trước. Ghi snapshot vào \`${modelsPath}\` dạng {"capturedAt","models":[{"id","displayName","quotaRemaining","quotaResets"}]}.`,
    '2. Nếu project là repo git: mỗi agent sửa code làm trên worktree + nhánh riêng `feat/<tên agent>` theo đúng `launchMechanism` của mình (`swarm_worker`, `codex_cli_default`, `codex_cli_isolated`, `agy_adc_isolated`, hoặc `ag_isolated_instance`); agent chỉ review thì chỉ đọc. Brief ghi rõ file được sửa và lệnh test.',
    '3. Mỗi agent xong thì báo kết quả (commit SHA và output test thật) về cho Coordinator.',
    '4. Ghép các nhánh vào `integration`, chạy test.'
  );
  if (task.codexReview) {
    lines.push('5. Gọi MCP `codex.codex_review_diff` (chỉ đọc) trên `main...integration`; chuyển lỗi về đúng agent sửa, tối đa 2 vòng.');
  }
  lines.push(`${task.codexReview ? 6 : 5}. Báo kết quả cuối ngắn gọn trong chat này.`);
  return lines.join('\n');
}

function buildSingleAgWindowPrompt(task, modelsPath, nick, pairs) {
  const identity = (nick && (nick.email || nick.label || nick.id)) || 'AG #2';
  const resolvedProfileDir = resolveNickProfileDirHint(nick);
  const secondaryCatalog = [
    {
      id: 'ag-default',
      label: (nick && nick.label) || identity,
      email: (nick && nick.email) || null,
      provider: 'antigravity',
      authMode: 'ag-default',
      isCurrent: true,
      profileDir: resolvedProfileDir,
    },
  ];
  const remapped = {
    ...task,
    title: `${(task && task.title) || 'Việc mới'} (Nhánh Cửa sổ AG độc lập · ${identity})`,
    agents: pairs.map((p) => ({ ...p.agent, nickId: 'ag-default' })),
  };
  const body = buildTaskPrompt(remapped, modelsPath, secondaryCatalog);
  const preflightLine = `- Pre-flight Cửa sổ độc lập BẮT BUỘC: Xác nhận cửa sổ Antigravity này (\`--user-data-dir "${resolvedProfileDir || ''}"\`) đang đăng nhập ĐÚNG tài khoản \`${identity}\` trước khi chạy; nếu đang ở tài khoản khác thì DỪNG NGAY LẬP TỨC, tuyệt đối không chạy nhầm.`;
  return `${body}\n${preflightLine}`;
}

function buildSecondaryAgPrompt(task, modelsPath, nickCatalogOrMap = null, targetNickId = null) {
  const agents = Array.isArray(task && task.agents) ? task.agents : [];
  const resolvedPairs = agents.map((a) => ({
    agent: a,
    nick: a && a.nickId ? findNick(nickCatalogOrMap, a.nickId) : null,
  }));
  const agContext = planFromResolvedPairs(resolvedPairs);

  let slot2Pairs = resolvedPairs.filter((p) => Boolean(p.nick && launchMechanismForNick(p.nick, agContext) === 'ag_isolated_instance'));
  if (targetNickId != null && String(targetNickId).trim() !== '') {
    const cleanTarget = String(targetNickId).trim();
    slot2Pairs = slot2Pairs.filter((p) => nickMatchesId(p.nick, cleanTarget));
  }
  if (!slot2Pairs.length) return null;

  const groups = new Map();
  for (const pair of slot2Pairs) {
    const nid = pair.nick.id;
    if (!groups.has(nid)) {
      groups.set(nid, { nick: pair.nick, pairs: [] });
    }
    groups.get(nid).pairs.push(pair);
  }

  if (groups.size === 1) {
    const only = [...groups.values()][0];
    return buildSingleAgWindowPrompt(task, modelsPath, only.nick, only.pairs);
  }

  const blocks = [];
  for (const { nick, pairs } of groups.values()) {
    const headerIdentity = nick.email || nick.label || nick.id;
    const resolvedProfileDir = resolveNickProfileDirHint(nick) || '';
    const single = buildSingleAgWindowPrompt(task, modelsPath, nick, pairs);
    blocks.push(
      [
        `=== CỬA SỔ ĐỘC LẬP [${headerIdentity}] ===`,
        `Chỉ dán khối này vào đúng cửa sổ Antigravity độc lập của \`${headerIdentity}\` (\`--user-data-dir "${resolvedProfileDir}"\`). Tuyệt đối KHÔNG dán chung với cửa sổ của tài khoản khác!`,
        '',
        single,
      ].join('\n')
    );
  }
  return blocks.join('\n\n');
}

function buildRefreshModelsPrompt(modelsPath) {
  return [
    'Gọi tool `swarm` action `models` với all:true (không add worker nào).',
    `Ghi vào \`${modelsPath}\` dạng {"capturedAt": "<ISO now>", "models": [{"id","displayName","quotaRemaining","quotaResets"}]}. Trả lời một dòng: số model theo GPT / Gemini / Claude.`,
  ].join('\n');
}

module.exports = {
  canUsePrimarySwarmWindow,
  planTaskAgExecution,
  launchMechanismForNick,
  buildTaskPrompt,
  buildSecondaryAgPrompt,
  buildRefreshModelsPrompt,
};
