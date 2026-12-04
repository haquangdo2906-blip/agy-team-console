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

function buildNickExecLine(agent, nick) {
  const mode = nick.authMode || 'ag-default';
  if (mode === 'byom-chatgpt') {
    return `- @${agent.name}: kiểm tra \`agy-byom chatgpt use --account ${nick.byomAccountId || nick.id}\` trước, sau đó \`swarm add\` worker \`@${agent.name}\` pin \`model: "${agent.model}"\`.`;
  }
  if (mode === 'codex-home') {
    return `- @${agent.name}: chạy worker thực thi qua Codex CLI với biến môi trường cô lập \`CODEX_HOME="${nick.profileDir || ''}"\` và \`-m "${agent.model}"\` trên worktree/nhánh \`feat/${agent.name}\`.`;
  }
  if (mode === 'ag-adc') {
    return `- @${agent.name}: chạy worker thực thi qua \`agy -p\` với biến môi trường cô lập \`CLOUDSDK_CONFIG="${nick.profileDir || ''}"\`, \`AGY_ADC_AUTH="true"\`, \`GOOGLE_CLOUD_QUOTA_PROJECT="${nick.gcpProject || ''}"\` và \`--model "${agent.model}"\` trên worktree/nhánh \`feat/${agent.name}\`.`;
  }
  if (mode === 'byom-api') {
    return `- @${agent.name}: \`swarm add\` worker \`@${agent.name}\` pin \`model: "${agent.model}"\` (route model riêng trên \`agy-byom\`).`;
  }
  return `- @${agent.name}: \`swarm add\` worker \`@${agent.name}\` pin \`model: "${agent.model}"\`.`;
}

function buildTaskPrompt(task, modelsPath, nickCatalogOrMap = null) {
  const lines = [`Dùng /swarm cho việc "${task.title}".`, `Project: \`${task.project}\``];
  if (task.goal) lines.push(`Mục tiêu: ${task.goal}`);
  lines.push('', 'Agent (pin đúng model, add tất cả trong cùng một lượt để chạy song song):');

  const resolvedPairs = (Array.isArray(task.agents) ? task.agents : []).map((a) => ({
    agent: a,
    nick: a && a.nickId ? findNick(nickCatalogOrMap, a.nickId) : null,
  }));

  resolvedPairs.forEach(({ agent: a, nick }) => {
    if (nick) {
      lines.push(`- @${a.name} · [Nick: ${nick.label} (\`${nick.id}\`, ${nick.authMode})] · \`${a.model}\` — ${a.mission}`);
    } else {
      lines.push(`- @${a.name} · \`${a.model}\` — ${a.mission}`);
    }
  });

  const pinnedPairs = resolvedPairs.filter((p) => Boolean(p.nick));
  if (pinnedPairs.length) {
    lines.push('', 'Thực thi đúng Nick & Model đã ghim (chạy song song):');
    pinnedPairs.forEach(({ agent, nick }) => {
      lines.push(buildNickExecLine(agent, nick));
    });
    lines.push(
      '- QUY TẮC CỨNG: Tuyệt đối KHÔNG tự ý đổi sang nick hay model khác nếu nick được chỉ định lỗi xác thực hoặc hết lượt — phải dừng và báo ngay trong chat Antigravity.'
    );
  }

  lines.push(
    '',
    'Cách làm:',
    `1. Kiểm tra \`swarm models\`; nếu model nào hết lượt thì báo tao trước. Ghi snapshot vào \`${modelsPath}\` dạng {"capturedAt","models":[{"id","displayName","quotaRemaining","quotaResets"}]}.`,
    '2. Nếu project là repo git: agent sửa code làm trên worktree + nhánh riêng `feat/<tên agent>`; agent chỉ review thì chỉ đọc. Brief ghi rõ file được sửa và lệnh test.',
    '3. Mỗi agent xong thì báo @coordinator kèm commit SHA và output test thật.',
    '4. Ghép các nhánh vào `integration`, chạy test.'
  );
  if (task.codexReview) {
    lines.push('5. Gọi MCP `codex.codex_review_diff` (chỉ đọc) trên `main...integration`; chuyển lỗi về đúng agent sửa, tối đa 2 vòng.');
  }
  lines.push(`${task.codexReview ? 6 : 5}. Báo kết quả cuối ngắn gọn trong chat này.`);
  return lines.join('\n');
}

function buildRefreshModelsPrompt(modelsPath) {
  return [
    'Gọi tool `swarm` action `models` với all:true (không add worker nào).',
    `Ghi vào \`${modelsPath}\` dạng {"capturedAt": "<ISO now>", "models": [{"id","displayName","quotaRemaining","quotaResets"}]}. Trả lời một dòng: số model theo GPT / Gemini / Claude.`,
  ].join('\n');
}

module.exports = { buildTaskPrompt, buildRefreshModelsPrompt };
