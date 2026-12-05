'use strict';

const store = require('../lib/store');
const swarm = require('../lib/swarm');
const agentFeed = require('../overlay/agent-feed');

const RGB_FLAG = 0x1000000;
const FLAG_BOLD = 1;
const FLAG_DIM = 4;

const DONE_LINGER_MS = 45000;
const MAX_OFFICE_WORKERS = 24;

const DESK_IDS = [
  ...Array.from({ length: 16 }, (_, i) => `desk-${i + 1}`),
  ...Array.from({ length: 12 }, (_, i) => `beanbag-${i + 1}`),
];

const AGENT_PALETTE = [
  '#10b981',
  '#06b6d4',
  '#8b5cf6',
  '#f59e0b',
  '#f43f5e',
  '#3b82f6',
  '#4f86f7',
  '#ff8a5b',
];

function redactSafe(fn, text) {
  if (!text) return '';
  const str = String(text);
  return typeof fn === 'function' ? fn(str) : str;
}

function cleanText(redactFn, text, maxLen = 120) {
  const s = redactSafe(redactFn, text)
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function slugify(val, maxLen = 28) {
  const clean = String(val || '')
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (clean || 'agent').slice(0, maxLen);
}

function hexToRgbInt(hex) {
  const m = String(hex || '').trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return RGB_FLAG | 0x38bdf8;
  return RGB_FLAG | parseInt(m[1], 16);
}

function providerFromModel(modelStr) {
  const s = String(modelStr || '').toLowerCase();
  if (s.includes('claude') || s.includes('opus') || s.includes('sonnet') || s.includes('haiku')) {
    return 'claude';
  }
  if (s.includes('codex') || s.includes('gpt')) {
    return 'codex';
  }
  return 'custom';
}

function validModelForOffice(provider, modelStr) {
  const s = String(modelStr || '').trim();
  if (!s) return undefined;
  if (provider === 'claude') {
    const low = s.toLowerCase();
    if (low.includes('fable')) return 'fable';
    if (low.includes('opus')) return 'opus';
    if (low.includes('sonnet')) return 'sonnet';
    if (low.includes('haiku')) return 'haiku';
    return undefined;
  }
  if (provider === 'codex') {
    return /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(s) ? s : undefined;
  }
  return undefined;
}

function shortModelDisplay(redactFn, modelStr) {
  if (!modelStr) return 'AGY Agent';
  const low = String(modelStr).toLowerCase();
  if (low.includes('carbon')) return 'Gemini Carbon';
  if (low.includes('hydrogen')) return 'Gemini Hydrogen';
  if (low.includes('neon')) return 'Gemini Neon';
  if (low.includes('orchestrator')) return 'Gemini Orchestrator';
  if (low.includes('flash')) return 'Gemini Flash';
  if (low.includes('gemini')) return 'Gemini';
  if (low.includes('opus')) return 'Claude Opus';
  if (low.includes('sonnet')) return 'Claude Sonnet';
  if (low.includes('haiku')) return 'Claude Haiku';
  if (low.includes('claude')) return 'Claude';
  if (low.includes('codex') || low.includes('gpt')) return 'GPT · Codex';
  return cleanText(redactFn, modelStr, 28) || 'AGY Agent';
}

function mapToolToAction(toolName, status) {
  if (status !== 'working') return undefined;
  const t = String(toolName || '').toLowerCase();
  if (
    t === 'read_file' ||
    t === 'view_file' ||
    t === 'read_board' ||
    t === 'list_resources' ||
    t === 'read_resource'
  ) {
    return 'read';
  }
  if (t === 'search_web' || t === 'fetch_web_page' || t === 'search_marketplace') {
    return 'web';
  }
  return 'edit';
}

function wrapLines(text, width, maxLines) {
  const src = String(text || '').trim();
  if (!src || width <= 0 || maxLines <= 0) return [];
  const words = src.split(/\s+/);
  const out = [];
  let line = '';
  for (const w of words) {
    const chunk = w.length > width ? `${w.slice(0, width - 1)}…` : w;
    if (!line) {
      line = chunk;
    } else if (line.length + 1 + chunk.length <= width) {
      line += ` ${chunk}`;
    } else {
      out.push(line);
      if (out.length >= maxLines) return out;
      line = chunk;
    }
  }
  if (line && out.length < maxLines) out.push(line);
  return out;
}

function buildScreenFrameForAgent(agent, { cols = 72, rows = 16, redactFn } = {}) {
  const accentFg = hexToRgbInt(agent && agent.color);
  const whiteFg = RGB_FLAG | 0xf1f5f9;
  const mutedFg = RGB_FLAG | 0x94a3b8;
  const statusFg =
    agent && agent.status === 'working'
      ? RGB_FLAG | 0x34d399
      : agent && agent.status === 'done'
      ? RGB_FLAG | 0xa7f3d0
      : RGB_FLAG | 0xfbbf24;

  const lines = {};
  const put = (rowIdx, text, fg, flags = 0) => {
    if (rowIdx < 0 || rowIdx >= rows) return;
    const cleaned = cleanText(redactFn, text, cols);
    if (cleaned) {
      lines[rowIdx] = [[cleaned, fg, -1, flags]];
    } else {
      lines[rowIdx] = [];
    }
  };

  for (let r = 0; r < rows; r += 1) lines[r] = [];

  const handle = cleanText(redactFn, (agent && agent.name) || 'agent', 24);
  const modelText = cleanText(redactFn, (agent && agent.modelDisplay) || (agent && agent.model) || 'Antigravity', 34);
  const statusLabel =
    agent && agent.status === 'working'
      ? 'WORKING'
      : agent && agent.status === 'done'
      ? 'DONE'
      : agent && agent.status === 'starting'
      ? 'BOOTING'
      : 'READY';
  const badgeText = cleanText(redactFn, (agent && agent.badge) || statusLabel, 24);

  put(0, `${handle}  ·  ${modelText}`, accentFg, FLAG_BOLD);
  put(1, `> ${statusLabel} · ${badgeText}`, statusFg, FLAG_BOLD);
  put(2, '─'.repeat(Math.min(cols - 2, 46)), mutedFg, FLAG_DIM);

  const taskTitle = cleanText(redactFn, (agent && agent.taskTitle) || (agent && agent.prompt) || 'AGY Team Console', cols - 2);
  let row = 4;
  for (const l of wrapLines(`Task: ${taskTitle}`, cols - 2, 2)) {
    put(row++, l, whiteFg, 0);
  }

  row += 1;
  const headline = cleanText(redactFn, (agent && agent.activity) || (agent && agent.headline) || '', cols - 2);
  if (headline) {
    for (const l of wrapLines(`Now: ${headline}`, cols - 2, 3)) {
      put(row++, l, whiteFg, FLAG_BOLD);
    }
  }

  const detail = cleanText(redactFn, (agent && agent.detail) || (agent && agent.mission) || '', (cols - 2) * 3);
  if (detail && detail !== headline && row < rows - 1) {
    row += 1;
    for (const l of wrapLines(detail, cols - 2, Math.max(1, rows - row - 1))) {
      put(row++, l, mutedFg, 0);
    }
  }

  const cursorRow = Math.min(rows - 1, Math.max(1, row));
  return {
    cols,
    rows,
    full: true,
    cursor: [0, cursorRow],
    lines,
  };
}

function buildAnsiSnapshotForAgent(agent, { redactFn } = {}) {
  const handle = cleanText(redactFn, (agent && agent.name) || '@agent', 32);
  const role = cleanText(redactFn, (agent && agent.role) || 'Antigravity Agent', 36);
  const model = cleanText(redactFn, (agent && agent.modelDisplay) || (agent && agent.model) || 'Antigravity', 40);
  const status = cleanText(redactFn, (agent && agent.status) || 'working', 20).toUpperCase();
  const taskTitle = cleanText(redactFn, (agent && agent.taskTitle) || (agent && agent.prompt) || 'AGY Team Console', 120);
  const headline = cleanText(redactFn, (agent && agent.activity) || (agent && agent.headline) || '', 120);
  const detail = cleanText(redactFn, (agent && agent.detail) || (agent && agent.mission) || '', 260);

  const out = [
    `\x1b[1;36m${handle}\x1b[0m \x1b[2m(${role} · ${model})\x1b[0m`,
    `\x1b[32mTrạng thái:\x1b[0m ${status}`,
    `\x1b[33mCông việc:\x1b[0m ${taskTitle}`,
  ];
  if (headline) out.push(`\x1b[36mHoạt động:\x1b[0m ${headline}`);
  if (detail && detail !== headline) out.push(`\x1b[2m${detail}\x1b[0m`);
  out.push('');
  out.push('\x1b[2m──── Đồng bộ trực tiếp từ Antigravity Swarm / AGY Team Console ────\x1b[0m');
  return out.join('\r\n');
}

function sessionStatusFromRunState(runState, fallback = 'working') {
  const s = String(runState || '');
  if (!s) return fallback;
  if (/running|in_progress|active|streaming|generating/i.test(s)) return 'working';
  if (/idle|done|completed|finished|stopped|success/i.test(s)) return 'done';
  if (/fail|error|cancel/i.test(s)) return 'idle';
  return fallback;
}

function collectOfficeAgentsSnapshot({
  storeImpl = store,
  swarmImpl = swarm,
  feedImpl = agentFeed,
  brainRoot = process.env.AGY_BRAIN_ROOT || swarm.DEFAULT_BRAIN_ROOT,
  seatMap = new Map(),
  createdAtMap = new Map(),
  recentDoneMap = new Map(),
  now = Date.now(),
} = {}) {
  const redactFn = feedImpl && typeof feedImpl.redact === 'function' ? feedImpl.redact : null;
  const resolvedBrainRoot = brainRoot || process.env.AGY_BRAIN_ROOT || swarm.DEFAULT_BRAIN_ROOT;

  let liveFeed = { swarmTitle: '', agents: [] };
  if (feedImpl && typeof feedImpl.collectLiveAgents === 'function') {
    try {
      liveFeed = feedImpl.collectLiveAgents({
        brainRoot: resolvedBrainRoot,
        activeWindowMs: 12 * 60 * 1000,
      }) || { swarmTitle: '', agents: [] };
    } catch {
      liveFeed = { swarmTitle: '', agents: [] };
    }
  }

  const tasks = storeImpl && typeof storeImpl.loadTasks === 'function' ? storeImpl.loadTasks() : [];
  const runningTasks = Array.isArray(tasks) ? tasks.filter((t) => t && t.status === 'running') : [];
  const doneTasks = Array.isArray(tasks) ? tasks.filter((t) => t && t.status === 'done') : [];

  const taskAgentByHandle = new Map();
  for (const task of runningTasks) {
    const taskTitle = cleanText(redactFn, task.title || task.goal || 'Nhiệm vụ đang chạy', 64);
    for (const a of Array.isArray(task.agents) ? task.agents : []) {
      if (!a || !a.name) continue;
      const key = slugify(a.name, 28);
      if (!taskAgentByHandle.has(key)) {
        taskAgentByHandle.set(key, {
          taskTitle,
          mission: cleanText(redactFn, a.mission || task.goal || '', 140),
          model: a.model || '',
        });
      }
    }
  }

  const candidates = [];
  const coveredHandles = new Set();

  // 1. Live Swarm & Active Antigravity Conversation Agents
  const feedAgents = Array.isArray(liveFeed.agents) ? liveFeed.agents : [];
  const swarmTitle = cleanText(redactFn, liveFeed.swarmTitle || '', 56);
  for (let i = 0; i < feedAgents.length; i += 1) {
    const fa = feedAgents[i];
    if (!fa) continue;
    const rawHandle = String(fa.handle || fa.id || `agent-${i + 1}`);
    const handleSlug = slugify(rawHandle, 28);
    coveredHandles.add(handleSlug);

    const id = fa.isSwarmMember ? `agy-swarm-${handleSlug}` : `agy-conv-${slugify(fa.id || handleSlug, 28)}`;
    const matchedTask = taskAgentByHandle.get(handleSlug);
    const displayHandle = rawHandle.startsWith('@') ? rawHandle.slice(0, 24) : `@${rawHandle.slice(0, 23)}`;
    const modelStr = String(fa.rawModel || (matchedTask && matchedTask.model) || fa.model || '');
    const provider = providerFromModel(modelStr);
    const model = validModelForOffice(provider, modelStr);
    const modelDisplay = shortModelDisplay(redactFn, modelStr);
    const status = fa.working ? 'working' : /^Đã chốt xong/i.test(String(fa.headline || '')) ? 'done' : 'idle';
    const action = mapToolToAction(fa.tool || (fa.targetFile && /test|md/i.test(fa.targetFile) ? 'read_file' : 'edit_file'), status);
    const headline = cleanText(redactFn, fa.headline || (status === 'working' ? 'Đang xử lý...' : 'Đang trực chờ lệnh'), 78);
    const detail = cleanText(redactFn, fa.detail || (matchedTask && matchedTask.mission) || '', 120);
    const taskTitle = cleanText(redactFn, (matchedTask && matchedTask.taskTitle) || swarmTitle || fa.role || 'Antigravity Swarm', 64);

    candidates.push({
      id,
      name: cleanText(redactFn, displayHandle, 24),
      role: cleanText(redactFn, fa.role || 'Swarm Worker', 32),
      color: fa.color || AGENT_PALETTE[i % AGENT_PALETTE.length],
      provider,
      model,
      modelDisplay,
      status,
      acked: status !== 'done',
      action,
      badge: cleanText(redactFn, fa.badge || (status === 'working' ? 'ĐANG CÀY' : status === 'done' ? 'ĐÃ CHỐT' : 'TRỰC CHỜ'), 24),
      taskTitle,
      activity: headline,
      headline,
      detail,
      prompt: cleanText(redactFn, (matchedTask && matchedTask.mission) || detail || taskTitle, 160),
      workingSince: status === 'working' ? now - Math.min(fa.ageMs || 0, 3600000) : undefined,
    });
  }

  // 2. Active AGY Team Console running tasks & isolated secondary sessions
  for (const task of runningTasks) {
    const taskSlug = slugify(task.id || task.title || 'task', 16);
    const taskTitle = cleanText(redactFn, task.title || task.goal || 'Nhiệm vụ đang chạy', 64);
    const rawAgents = Array.isArray(task.agents) && task.agents.length
      ? task.agents
      : [{ name: task.primarySession?.nickId || 'coordinator', model: 'gemini-4-carbon-high', mission: task.goal || taskTitle }];
    const secSessions = Array.isArray(task.secondarySessions) ? task.secondarySessions : [];

    for (let i = 0; i < rawAgents.length; i += 1) {
      const a = rawAgents[i];
      if (!a) continue;
      const rawName = String(a.name || `agent-${i + 1}`);
      const handleSlug = slugify(rawName, 24);
      if (coveredHandles.has(handleSlug)) continue;
      coveredHandles.add(handleSlug);

      const matchedSec = secSessions.find(
        (s) => s && ((a.nickId && s.nickId === a.nickId) || (Array.isArray(s.agentNames) && s.agentNames.includes(rawName)))
      );

      let status = 'working';
      if (matchedSec) {
        if (matchedSec.pushed === false) status = 'starting';
        else status = sessionStatusFromRunState(matchedSec.runState, 'working');
      } else if (task.primarySession && task.primarySession.runState) {
        status = sessionStatusFromRunState(task.primarySession.runState, 'working');
      }

      const id = `agy-task-${taskSlug}-${handleSlug}`.slice(0, 48);
      const modelStr = String(a.model || '');
      const provider = providerFromModel(modelStr);
      const model = validModelForOffice(provider, modelStr);
      const modelDisplay = shortModelDisplay(redactFn, modelStr);
      const mission = cleanText(redactFn, a.mission || task.goal || taskTitle, 140);
      const action = mapToolToAction('edit_file', status);

      candidates.push({
        id,
        name: cleanText(redactFn, rawName.startsWith('@') ? rawName : `@${rawName}`, 24),
        role: cleanText(redactFn, matchedSec ? 'AG Cửa sổ phụ' : 'Task Worker', 32),
        color: AGENT_PALETTE[(candidates.length + i) % AGENT_PALETTE.length],
        provider,
        model,
        modelDisplay,
        status,
        acked: status !== 'done',
        action,
        badge: status === 'working' ? 'ĐANG CÀY' : status === 'starting' ? 'KHỞI CHẠY' : 'ĐÃ CHỐT',
        taskTitle,
        activity: cleanText(redactFn, mission || `Đang thực hiện: ${taskTitle}`, 78),
        headline: cleanText(redactFn, mission || taskTitle, 78),
        detail: mission,
        prompt: mission || taskTitle,
        workingSince: status === 'working' ? Date.parse(task.runStartedAt || '') || now : undefined,
      });
    }
  }

  // 3. Keep recently completed task workers briefly so their 3D avatars celebrate "DONE!"
  const activeIds = new Set(candidates.map((c) => c.id));
  for (const task of doneTasks) {
    const taskSlug = slugify(task.id || task.title || 'task', 16);
    const updatedMs = Date.parse(task.updatedAt || '');
    const isRecent = Number.isFinite(updatedMs) && now - updatedMs >= 0 && now - updatedMs <= DONE_LINGER_MS;
    if (!isRecent) continue;
    for (let i = 0; i < (Array.isArray(task.agents) ? task.agents.length : 0); i += 1) {
      const a = task.agents[i];
      if (!a || !a.name) continue;
      const handleSlug = slugify(a.name, 24);
      const id = `agy-task-${taskSlug}-${handleSlug}`.slice(0, 48);
      if (activeIds.has(id) || !seatMap.has(id)) continue;
      if (!recentDoneMap.has(id)) recentDoneMap.set(id, now);
      if (now - recentDoneMap.get(id) > DONE_LINGER_MS) continue;

      const taskTitle = cleanText(redactFn, task.title || 'Hoàn thành nhiệm vụ', 64);
      const modelStr = String(a.model || '');
      const provider = providerFromModel(modelStr);
      candidates.push({
        id,
        name: cleanText(redactFn, a.name.startsWith('@') ? a.name : `@${a.name}`, 24),
        role: 'Task Worker',
        color: AGENT_PALETTE[(candidates.length + i) % AGENT_PALETTE.length],
        provider,
        model: validModelForOffice(provider, modelStr),
        modelDisplay: shortModelDisplay(redactFn, modelStr),
        status: 'done',
        acked: false,
        action: undefined,
        badge: 'ĐÃ CHỐT',
        taskTitle,
        activity: 'Đã hoàn thành nhiệm vụ!',
        headline: 'Đã hoàn thành nhiệm vụ!',
        detail: cleanText(redactFn, a.mission || taskTitle, 120),
        prompt: cleanText(redactFn, a.mission || taskTitle, 160),
      });
      activeIds.add(id);
    }
  }

  for (const key of [...recentDoneMap.keys()]) {
    if (!activeIds.has(key) || now - recentDoneMap.get(key) > DONE_LINGER_MS) {
      recentDoneMap.delete(key);
    }
  }

  // Assign sticky desks so characters stay seated at the same workstation across polls
  const clipped = candidates.slice(0, MAX_OFFICE_WORKERS);
  const nextIds = new Set(clipped.map((c) => c.id));
  for (const existingId of [...seatMap.keys()]) {
    if (!nextIds.has(existingId)) seatMap.delete(existingId);
  }
  for (const existingId of [...createdAtMap.keys()]) {
    if (!nextIds.has(existingId)) createdAtMap.delete(existingId);
  }

  const usedDesks = new Set();
  for (const c of clipped) {
    const prevDesk = seatMap.get(c.id);
    if (prevDesk && DESK_IDS.includes(prevDesk) && !usedDesks.has(prevDesk)) {
      usedDesks.add(prevDesk);
    } else if (prevDesk) {
      seatMap.delete(c.id);
    }
  }

  const workers = clipped.map((c) => {
    let deskId = seatMap.get(c.id);
    if (!deskId || !DESK_IDS.includes(deskId)) {
      deskId = DESK_IDS.find((d) => !usedDesks.has(d)) || DESK_IDS[usedDesks.size % DESK_IDS.length];
      seatMap.set(c.id, deskId);
      usedDesks.add(deskId);
    }
    if (!createdAtMap.has(c.id)) createdAtMap.set(c.id, now);
    const createdAt = createdAtMap.get(c.id);

    const workerInfo = {
      id: c.id,
      kind: 'agent',
      provider: c.provider,
      ...(c.model ? { model: c.model } : {}),
      deskId,
      name: c.name,
      color: c.color,
      status: c.status,
      acked: Boolean(c.acked),
      ...(c.action ? { action: c.action } : {}),
      createdBy: 'AGY Team Console',
      createdAt,
      ...(c.workingSince ? { workingSince: c.workingSince } : {}),
      cols: 72,
      rows: 16,
      viewers: [],
      viewerIds: [],
      activity: c.activity,
      prompt: c.prompt,
      task: {
        name: cleanText(redactFn, `${c.modelDisplay} · ${c.taskTitle}`, 64),
        summary: cleanText(redactFn, `${c.badge}: ${c.headline || c.detail || c.taskTitle}`, 120),
      },
      screen: buildScreenFrameForAgent(c, { cols: 72, rows: 16, redactFn }),
      ansiSnapshot: buildAnsiSnapshotForAgent(c, { redactFn }),
    };
    return workerInfo;
  });

  const activeCount = workers.filter((w) => w.status === 'working' || w.status === 'starting').length;
  return {
    swarmTitle,
    activeCount,
    totalCount: workers.length,
    updatedAt: now,
    workers,
  };
}

function createOfficeBridge(deps = {}) {
  const storeImpl = deps.store || store;
  const swarmImpl = deps.swarm || swarm;
  const feedImpl = deps.agentFeed || agentFeed;
  const getOfficeView = typeof deps.getOfficeView === 'function' ? deps.getOfficeView : () => deps.officeView || null;
  const isOfficeOrigin = typeof deps.isOfficeOrigin === 'function' ? deps.isOfficeOrigin : () => true;
  const onSync = typeof deps.onSync === 'function' ? deps.onSync : null;
  const intervalMs = Number.isFinite(deps.intervalMs) && deps.intervalMs > 0 ? Number(deps.intervalMs) : 2000;

  const seatMap = new Map();
  const createdAtMap = new Map();
  const recentDoneMap = new Map();

  let timer = null;
  let lastStatus = {
    activeCount: 0,
    totalCount: 0,
    swarmTitle: '',
    updatedAt: 0,
  };

  function resolveBrainRoot() {
    if (typeof deps.getBrainRoot === 'function') return deps.getBrainRoot();
    return deps.brainRoot || process.env.AGY_BRAIN_ROOT || swarmImpl.DEFAULT_BRAIN_ROOT;
  }

  function pushToOfficeView(snapshot) {
    const view = getOfficeView();
    if (!view || !view.webContents || (typeof view.webContents.isDestroyed === 'function' && view.webContents.isDestroyed())) {
      return false;
    }
    const url = typeof view.webContents.getURL === 'function' ? view.webContents.getURL() : '';
    if (!url || !isOfficeOrigin(url)) return false;
    try {
      view.webContents.send('office:agents', snapshot);
      return true;
    } catch {
      return false;
    }
  }

  function syncNow() {
    const snapshot = collectOfficeAgentsSnapshot({
      storeImpl,
      swarmImpl,
      feedImpl,
      brainRoot: resolveBrainRoot(),
      seatMap,
      createdAtMap,
      recentDoneMap,
      now: Date.now(),
    });

    const summary = {
      activeCount: snapshot.activeCount,
      totalCount: snapshot.totalCount,
      swarmTitle: snapshot.swarmTitle,
      updatedAt: snapshot.updatedAt,
    };

    const changed =
      summary.activeCount !== lastStatus.activeCount ||
      summary.totalCount !== lastStatus.totalCount ||
      summary.swarmTitle !== lastStatus.swarmTitle;

    lastStatus = summary;
    pushToOfficeView(snapshot);

    if (changed && onSync) {
      try {
        onSync(summary);
      } catch {
        // ignore listener errors
      }
    }

    return snapshot;
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => {
      try {
        syncNow();
      } catch {
        // ignore transient read lock
      }
    }, intervalMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function getStatus() {
    return { ...lastStatus };
  }

  return {
    start,
    stop,
    syncNow,
    getStatus,
    isRunning: () => Boolean(timer),
  };
}

module.exports = {
  DESK_IDS,
  AGENT_PALETTE,
  RGB_FLAG,
  collectOfficeAgentsSnapshot,
  buildScreenFrameForAgent,
  buildAnsiSnapshotForAgent,
  createOfficeBridge,
};
