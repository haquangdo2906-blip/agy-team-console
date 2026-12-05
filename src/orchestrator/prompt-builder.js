'use strict';

const planner = require('./execution-planner');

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
  const mech = planner.launchMechanismForNick(nick, context);
  const display = formatNickLabelWithEmail(nick);
  const profileDir = planner.resolveNickProfileDirHint(nick) || '';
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
        ...(nick && nick.accountKey ? { accountKey: nick.accountKey } : {}),
        ...(nick && nick.email ? { email: nick.email } : {}),
        provider: (nick && nick.provider) || null,
        authMode,
        launchMechanism: nick
          ? planner.launchMechanismForNick(nick, context)
          : planner.launchMechanismForNick(authMode, context),
        profileDir: planner.resolveNickProfileDirHint(nick),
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

  const resolvedPairs = planner.resolveTaskAgentPairs(task, nickCatalogOrMap);
  const agContext = planner.planFromResolvedPairs(resolvedPairs);

  resolvedPairs.forEach(({ agent: a, nick }) => {
    const missionText = a.mission || task.goal || 'Thực hiện phần việc được phân công';
    if (nick) {
      const mech = planner.launchMechanismForNick(nick, agContext);
      lines.push(
        `- @${a.name} · [Nick: ${formatNickLabelWithEmail(nick)} (\`${nick.id}\`, ${nick.authMode}, ${mech})] · \`${a.model}\` — ${missionText}`
      );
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
  const resolvedProfileDir = planner.resolveNickProfileDirHint(nick);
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

function pickGroupModel(pairs = []) {
  for (const p of pairs) {
    const m = p && p.agent && typeof p.agent.model === 'string' ? p.agent.model.trim() : '';
    if (m && !m.toLowerCase().startsWith('byom/') && !/^(?:gpt|o1|o3|o4|codex)/i.test(m)) {
      return m;
    }
  }
  return 'gemini-4-hydrogen-high';
}

function buildSecondaryDispatches(task, modelsPath, nickCatalogOrMap = null, opts = {}) {
  const resolvedPairs = planner.resolveTaskAgentPairs(task, nickCatalogOrMap);
  const agContext = planner.planFromResolvedPairs(resolvedPairs, opts);
  const targetNickId =
    opts && typeof opts.targetNickId === 'string' && opts.targetNickId.trim() ? opts.targetNickId.trim() : null;

  let slot2Pairs = resolvedPairs.filter((p) =>
    Boolean(p.nick && planner.launchMechanismForNick(p.nick, agContext) === 'ag_isolated_instance')
  );
  if (targetNickId) {
    slot2Pairs = slot2Pairs.filter((p) => planner.nickMatchesId(p.nick, targetNickId));
  }
  if (!slot2Pairs.length) return [];

  const groups = new Map();
  for (const pair of slot2Pairs) {
    const nid = String(pair.nick.id || '').trim();
    if (!nid) continue;
    if (!groups.has(nid)) {
      groups.set(nid, { nick: pair.nick, pairs: [] });
    }
    groups.get(nid).pairs.push(pair);
  }

  const out = [];
  for (const { nick, pairs } of groups.values()) {
    const promptText = buildSingleAgWindowPrompt(task, modelsPath, nick, pairs);
    const email = nick.email && String(nick.email).trim() ? String(nick.email).trim() : null;
    const profileDir = planner.resolveNickProfileDirHint(nick) || null;
    const accountKey = nick.accountKey || planner.canonicalAgAccountKey(nick) || null;
    out.push({
      nickId: nick.id,
      accountKey,
      email,
      profileDir,
      nick,
      agents: pairs.map((p) => p.agent),
      model: pickGroupModel(pairs),
      prompt: promptText,
    });
  }
  return out;
}

function buildSecondaryAgPrompt(task, modelsPath, nickCatalogOrMap = null, targetNickId = null) {
  const dispatches = buildSecondaryDispatches(task, modelsPath, nickCatalogOrMap, { targetNickId });
  if (!dispatches.length) return null;
  if (dispatches.length === 1) {
    return dispatches[0].prompt;
  }

  const blocks = [];
  for (const item of dispatches) {
    const nick = item.nick;
    const headerIdentity = nick.email || nick.label || nick.id;
    const resolvedProfileDir = item.profileDir || '';
    blocks.push(
      [
        `=== CỬA SỔ ĐỘC LẬP [${headerIdentity}] ===`,
        `Chỉ dán khối này vào đúng cửa sổ Antigravity độc lập của \`${headerIdentity}\` (\`--user-data-dir "${resolvedProfileDir}"\`). Tuyệt đối KHÔNG dán chung với cửa sổ của tài khoản khác!`,
        '',
        item.prompt,
      ].join('\n')
    );
  }
  return blocks.join('\n\n');
}

function buildPrimaryDispatchPlan(task, modelsPath, nickCatalogOrMap = null, opts = {}) {
  const lookup =
    nickCatalogOrMap instanceof Map
      ? nickCatalogOrMap
      : Array.isArray(nickCatalogOrMap)
      ? planner.buildNickLookupMap(nickCatalogOrMap)
      : nickCatalogOrMap;
  const plan = planner.planTaskAgExecution(task, lookup, opts);
  const pushPrimary = planner.shouldPushTaskToPrimaryChat(task, lookup, opts);
  const primaryNick = plan.primarySwarmNickId ? planner.findNick(lookup, plan.primarySwarmNickId) : null;
  const expectedEmail =
    primaryNick && typeof primaryNick.email === 'string' && primaryNick.email.trim()
      ? primaryNick.email.trim()
      : null;
  const primaryModel = planner.pickPrimarySwarmModel(task, lookup, opts);
  const promptText = buildTaskPrompt(task, modelsPath, lookup);
  return {
    plan,
    pushPrimary,
    primarySwarmNickId: plan.primarySwarmNickId,
    isolatedWindowNickIds: plan.isolatedWindowNickIds,
    primaryNick,
    expectedEmail,
    primaryModel,
    prompt: promptText,
  };
}

function buildRefreshModelsPrompt(modelsPath) {
  return [
    'Gọi tool `swarm` action `models` với all:true (không add worker nào).',
    `Ghi vào \`${modelsPath}\` dạng {"capturedAt": "<ISO now>", "models": [{"id","displayName","quotaRemaining","quotaResets"}]}. Trả lời một dòng: số model theo GPT / Gemini / Claude.`,
  ].join('\n');
}

module.exports = {
  formatNickLabelWithEmail,
  buildNickExecLine,
  buildExecutionManifest,
  buildTaskPrompt,
  buildSingleAgWindowPrompt,
  buildSecondaryDispatches,
  buildSecondaryAgPrompt,
  buildPrimaryDispatchPlan,
  buildRefreshModelsPrompt,
};
