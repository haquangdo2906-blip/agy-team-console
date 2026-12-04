'use strict';

function findNick(nickCatalogOrMap, nickId) {
  if (!nickId || !nickCatalogOrMap) return null;
  if (nickCatalogOrMap instanceof Map) {
    return nickCatalogOrMap.get(nickId) || null;
  }
  if (Array.isArray(nickCatalogOrMap)) {
    return nickCatalogOrMap.find((n) => n && n.id === nickId) || null;
  }
  if (typeof nickCatalogOrMap === 'object') {
    return Object.prototype.hasOwnProperty.call(nickCatalogOrMap, nickId) ? nickCatalogOrMap[nickId] || null : null;
  }
  return null;
}

function launchMechanismForAuthMode(authMode) {
  if (authMode === 'codex-default') return 'codex_cli_default';
  if (authMode === 'codex-home') return 'codex_cli_isolated';
  if (authMode === 'ag-adc') return 'agy_adc_isolated';
  if (authMode === 'ag-profile') return 'ag_isolated_instance';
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

function buildNickExecLine(agent, nick) {
  const mode = nick.authMode || 'ag-default';
  const mech = launchMechanismForAuthMode(mode);
  const display = formatNickLabelWithEmail(nick);
  if (mode === 'byom-chatgpt') {
    return `- @${agent.name} (\`launchMechanism: "${mech}"\`, \`byom-chatgpt\`): sau khi Pre-flight xác nhận chỉ-đọc rằng \`byomAccountId: "${nick.byomAccountId || nick.id}"\` đang \`active: true\` trong \`agy-byom chatgpt status --json\` (KHÔNG tự chạy \`agy-byom chatgpt use\`), gọi \`swarm add\` worker \`@${agent.name}\` pin \`model: "${agent.model}"\`.`;
  }
  if (mode === 'codex-default') {
    const emailHint = nick.email ? ` · tài khoản \`${nick.email}\`` : '';
    return `- @${agent.name} (\`launchMechanism: "${mech}"\`, \`codex-default\`): KHÔNG gọi \`swarm add\` bằng model của phiên chính; chạy \`codex exec -m "${agent.model}"\` (dùng phiên Codex CLI #1 mặc định \`~/.codex\`${emailHint}) trên worktree/nhánh riêng \`feat/${agent.name}\`.`;
  }
  if (mode === 'codex-home') {
    const emailHint = nick.email ? ` · tài khoản \`${nick.email}\`` : '';
    return `- @${agent.name} (\`launchMechanism: "${mech}"\`, \`codex-home\`): KHÔNG gọi \`swarm add\` bằng model của phiên chính; chạy \`codex exec -m "${agent.model}"\` với biến môi trường cô lập \`CODEX_HOME="${nick.profileDir || ''}"\`${emailHint} trên worktree/nhánh riêng \`feat/${agent.name}\`.`;
  }
  if (mode === 'ag-adc') {
    return `- @${agent.name} (\`launchMechanism: "${mech}"\`, \`ag-adc\`): KHÔNG gọi \`swarm add\` bằng phiên OAuth chính; chạy \`agy -p\` với biến môi trường cô lập \`CLOUDSDK_CONFIG="${nick.profileDir || ''}"\`, \`AGY_ADC_AUTH="true"\`, \`GOOGLE_CLOUD_QUOTA_PROJECT="${nick.gcpProject || ''}"\` và \`--model "${agent.model}"\` trên worktree/nhánh riêng \`feat/${agent.name}\`.`;
  }
  if (mode === 'ag-profile') {
    return `- @${agent.name} (\`launchMechanism: "${mech}"\`, \`ag-profile\`): phần việc của cửa sổ Antigravity độc lập "${display}" (\`--user-data-dir "${nick.profileDir || ''}"\`) pin \`model: "${agent.model}"\` trên nhánh \`feat/${agent.name}\` (chạy song song ở cửa sổ Antigravity #2 rồi ghép nhánh vào \`integration\`, KHÔNG tự ý chuyển sang phiên OAuth của Acc #1).`;
  }
  if (mode === 'byom-api') {
    return `- @${agent.name} (\`launchMechanism: "${mech}"\`, \`byom-api\`): gọi \`swarm add\` worker \`@${agent.name}\` pin \`model: "${agent.model}"\` (route model riêng trên \`agy-byom\`).`;
  }
  const agEmailHint = nick.email ? ` (phiên Gmail hiện tại: \`${nick.email}\`)` : '';
  return `- @${agent.name} (\`launchMechanism: "${mech}"\`, \`${mode}\`): gọi \`swarm add\` worker \`@${agent.name}\` pin \`model: "${agent.model}"\`${agEmailHint}.`;
}

function buildExecutionManifest(task, resolvedPairs) {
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
        authMode,
        launchMechanism: launchMechanismForAuthMode(authMode),
        profileDir: (nick && nick.profileDir) || null,
        byomAccountId: (nick && nick.byomAccountId) || null,
        byomProviderId: (nick && nick.byomProviderId) || null,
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

  resolvedPairs.forEach(({ agent: a, nick }) => {
    const missionText = a.mission || task.goal || 'Thực hiện phần việc được phân công';
    if (nick) {
      const mech = launchMechanismForAuthMode(nick.authMode);
      lines.push(`- @${a.name} · [Nick: ${formatNickLabelWithEmail(nick)} (\`${nick.id}\`, ${nick.authMode}, ${mech})] · \`${a.model}\` — ${missionText}`);
    } else {
      lines.push(`- @${a.name} · \`${a.model}\` — ${missionText}`);
    }
  });

  const manifest = buildExecutionManifest(task, resolvedPairs);
  lines.push('', 'AGY_EXECUTION_MANIFEST:', '```json', JSON.stringify(manifest, null, 2), '```');

  const pinnedPairs = resolvedPairs.filter((p) => Boolean(p.nick));
  if (pinnedPairs.length) {
    lines.push('', 'Thực thi theo `launchMechanism` của từng Nick đã ghim (chạy song song):');
    pinnedPairs.forEach(({ agent, nick }) => {
      lines.push(buildNickExecLine(agent, nick));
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
    '  - `ag-default` / `byom-api` (`launchMechanism: "swarm_worker"`): kiểm tra model khả dụng trong `swarm models` và phiên đăng nhập hợp lệ.',
    '  - `byom-chatgpt` (`launchMechanism: "swarm_worker"`): kiểm tra chỉ-đọc `agy-byom chatgpt status --json` xác nhận đúng `byomAccountId` đang `status === "connected"` và `active === true`. Nếu chưa active, DỪNG NGAY LẬP TỨC (không tự đổi tài khoản pool) và báo người dùng bấm **Giao việc** hoặc **Kích hoạt** trong AGY Team Console.',
    '  - `codex-default` (`launchMechanism: "codex_cli_default"`): kiểm tra chỉ-đọc `codex login status` trên phiên `~/.codex` mặc định xác nhận đã đăng nhập.',
    '  - `codex-home` (`launchMechanism: "codex_cli_isolated"`): kiểm tra chỉ-đọc `codex login status` với `CODEX_HOME="<profileDir>"` xác nhận đã đăng nhập.',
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
  const secondaryCatalog = [
    {
      id: 'ag-default',
      label: (nick && nick.label) || identity,
      email: (nick && nick.email) || null,
      authMode: 'ag-default',
      profileDir: (nick && nick.profileDir) || null,
    },
  ];
  const remapped = {
    ...task,
    title: `${(task && task.title) || 'Việc mới'} (Nhánh Cửa sổ AG độc lập · ${identity})`,
    agents: pairs.map((p) => ({ ...p.agent, nickId: 'ag-default' })),
  };
  const body = buildTaskPrompt(remapped, modelsPath, secondaryCatalog);
  const preflightLine = `- Pre-flight Cửa sổ độc lập BẮT BUỘC: Xác nhận cửa sổ Antigravity này (\`--user-data-dir "${(nick && nick.profileDir) || ''}"\`) đang đăng nhập ĐÚNG tài khoản \`${identity}\` trước khi chạy; nếu đang ở tài khoản khác thì DỪNG NGAY LẬP TỨC, tuyệt đối không chạy nhầm.`;
  return `${body}\n${preflightLine}`;
}

function buildSecondaryAgPrompt(task, modelsPath, nickCatalogOrMap = null, targetNickId = null) {
  const agents = Array.isArray(task && task.agents) ? task.agents : [];
  let slot2Pairs = agents
    .map((a) => ({ agent: a, nick: a && a.nickId ? findNick(nickCatalogOrMap, a.nickId) : null }))
    .filter((p) => Boolean(p.nick && p.nick.authMode === 'ag-profile'));
  if (targetNickId != null && String(targetNickId).trim() !== '') {
    const cleanTarget = String(targetNickId).trim();
    slot2Pairs = slot2Pairs.filter((p) => p.nick.id === cleanTarget);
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
    const single = buildSingleAgWindowPrompt(task, modelsPath, nick, pairs);
    blocks.push(
      [
        `=== CỬA SỔ ĐỘC LẬP [${headerIdentity}] ===`,
        `Chỉ dán khối này vào đúng cửa sổ Antigravity độc lập của \`${headerIdentity}\` (\`--user-data-dir "${nick.profileDir || ''}"\`). Tuyệt đối KHÔNG dán chung với cửa sổ của tài khoản khác!`,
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

module.exports = { buildTaskPrompt, buildSecondaryAgPrompt, buildRefreshModelsPrompt };
