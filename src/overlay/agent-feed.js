'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_BRAIN_ROOT = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const CONV_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;

const PALETTE = [
  { name: 'emerald', hex: '#10b981', glow: 'rgba(16, 185, 129, 0.35)' },
  { name: 'cyan', hex: '#06b6d4', glow: 'rgba(6, 182, 212, 0.35)' },
  { name: 'violet', hex: '#8b5cf6', glow: 'rgba(139, 92, 246, 0.35)' },
  { name: 'amber', hex: '#f59e0b', glow: 'rgba(245, 158, 11, 0.35)' },
  { name: 'rose', hex: '#f43f5e', glow: 'rgba(244, 63, 94, 0.35)' },
  { name: 'blue', hex: '#3b82f6', glow: 'rgba(59, 130, 246, 0.35)' },
];

function redact(text) {
  if (!text) return '';
  return String(text)
    .replace(/github_pat_[A-Za-z0-9_]{10,}/g, '••••')
    .replace(/gh[pousr]_[A-Za-z0-9_]{10,}/g, '••••')
    .replace(/sk-(?:proj-)?[A-Za-z0-9_-]{10,}/g, '••••')
    .replace(/AIza[0-9A-Za-z_-]{14,}/g, '••••')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1••••')
    .replace(/(GH_TOKEN=)\S+/g, '$1••••')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|oauth[_-]?token|client[_-]?secret|password|token)\s*[:=]\s*)\S+/gi, '$1••••')
    .replace(/[A-Za-z]:[/\\]{1,2}Users[/\\]{1,2}[^/\\\s"']+/gi, '~')
    .replace(/\/Users\/[^/\s"']+/g, '~')
    .replace(/\/home\/[^/\s"']+/g, '~');
}

function resolveSafeBrainPath(brainRoot, convId, ...subparts) {
  if (!brainRoot || typeof brainRoot !== 'string' || typeof convId !== 'string' || !CONV_ID_RE.test(convId)) {
    return null;
  }
  const rootResolved = path.resolve(brainRoot);
  const prefix = rootResolved.endsWith(path.sep) ? rootResolved : rootResolved + path.sep;
  const resolved = path.resolve(rootResolved, convId, ...subparts);
  if (!resolved.startsWith(prefix)) return null;
  return resolved;
}

function safeStatMtime(file) {
  if (!file) return 0;
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

function safeReadJson(file) {
  if (!file) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readTailLines(file, maxBytes = 98304) {
  if (!file) return [];
  let fd = null;
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size <= 0) return [];
    const readLen = Math.min(st.size, maxBytes);
    const pos = Math.max(0, st.size - readLen);
    fd = fs.openSync(file, 'r');
    const buf = Buffer.allocUnsafe(readLen);
    const bytes = fs.readSync(fd, buf, 0, readLen, pos);
    const raw = buf.subarray(0, bytes).toString('utf8');
    const lines = raw.split(/\r?\n/);
    if (pos > 0 && lines.length > 1) lines.shift();
    return lines.filter((l) => l.trim().length > 0);
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function cleanBaseName(rawPath) {
  if (!rawPath) return '';
  const cleaned = String(rawPath).replace(/^"+|"+$/g, '').trim();
  if (!cleaned) return '';
  return path.basename(cleaned);
}

function shortSnippet(text, maxLen = 96) {
  const s = redact(text)
    .replace(/<[^>]+>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*#_>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function shortModelLabel(modelStr) {
  if (!modelStr) return 'Agent';
  const s = String(modelStr).toLowerCase();
  if (s.includes('carbon')) return 'Gemini Carbon';
  if (s.includes('hydrogen')) return 'Gemini Hydrogen';
  if (s.includes('neon')) return 'Gemini Neon';
  if (s.includes('flash')) return 'Gemini Flash';
  if (s.includes('gemini')) return 'Gemini';
  if (s.includes('claude') || s.includes('opus') || s.includes('sonnet')) return 'Claude';
  if (s.includes('codex') || s.includes('gpt')) return 'GPT / Codex';
  return redact(modelStr).slice(0, 18);
}

function zoneForTarget(targetFile, toolName, slotIdx) {
  const f = String(targetFile || '').toLowerCase();
  const t = String(toolName || '').toLowerCase();
  const spreadX = ((slotIdx % 3) - 1) * 0.075;
  const spreadY = ((Math.floor(slotIdx / 3) % 3) - 1) * 0.075;

  if (f.endsWith('.css') || f.endsWith('.html') || f === 'app.js' || f.includes('renderer') || f.includes('overlay')) {
    return { zone: 'ui', nx: 0.68 + spreadX, ny: 0.34 + spreadY };
  }
  if (f === 'status.js' || f === 'store.js' || f === 'accounts.js' || f === 'prompt.js') {
    return { zone: 'backend', nx: 0.25 + spreadX, ny: 0.36 + spreadY };
  }
  if (f === 'main.js' || f === 'preload.js' || f.includes('office') || f === 'swarm.js') {
    return { zone: 'core', nx: 0.46 + spreadX, ny: 0.26 + spreadY };
  }
  if (f.includes('test') || f.includes('audit') || t === 'run_command') {
    return { zone: 'qa', nx: 0.46 + spreadX, ny: 0.68 + spreadY };
  }
  if (t === 'swarm' || t === 'send_message' || t === 'post_message' || t === 'read_board') {
    return { zone: 'coord', nx: 0.5 + spreadX, ny: 0.18 + Math.abs(spreadY) };
  }
  return { zone: 'work', nx: 0.38 + spreadX * 1.3, ny: 0.46 + spreadY * 1.2 };
}

function summarizeToolCall(tc) {
  if (!tc || typeof tc !== 'object') return null;
  const name = String(tc.name || '');
  const args = tc.args && typeof tc.args === 'object' ? tc.args : {};
  const fileArg = cleanBaseName(args.Path || args.TargetFile || args.ScriptPath || '');

  switch (name) {
    case 'edit_file':
    case 'replace_file_content':
    case 'multi_replace_file_content':
      return {
        tool: name,
        badge: 'ĐANG SỬA CODE',
        targetFile: fileArg,
        headline: fileArg ? `Đang sửa ${fileArg}` : 'Đang chỉnh sửa code',
      };
    case 'write_file':
      return {
        tool: name,
        badge: 'TẠO FILE',
        targetFile: fileArg,
        headline: fileArg ? `Đang ghi ${fileArg}` : 'Đang tạo file mới',
      };
    case 'read_file':
    case 'view_file':
      return {
        tool: name,
        badge: 'ĐỌC FILE',
        targetFile: fileArg,
        headline: fileArg ? `Đang đọc ${fileArg}` : 'Đang đọc tài liệu',
      };
    case 'run_command': {
      const sum = shortSnippet(args.toolSummary || '', 56);
      return {
        tool: name,
        badge: 'CHẠY LỆNH',
        targetFile: '',
        headline: sum ? `Chạy: ${sum}` : 'Đang chạy lệnh kiểm tra',
      };
    }
    case 'swarm': {
      const act = shortSnippet(String(args.action || ''), 24);
      const who = shortSnippet(String(args.name || ''), 28);
      return {
        tool: name,
        badge: 'ĐIỀU PHỐI SWARM',
        targetFile: '',
        headline: act === 'add' && who ? `Giao việc cho @${who}` : `Điều phối Swarm (${act || 'status'})`,
      };
    }
    case 'invoke_subagent': {
      const role = shortSnippet(args.Role || args.TypeName || 'subagent', 36);
      return {
        tool: name,
        badge: 'GỌI SUBAGENT',
        targetFile: '',
        headline: `Gọi subagent: ${role}`,
      };
    }
    case 'call_mcp_tool': {
      const tName = shortSnippet(String(args.ToolName || args.ServerName || 'MCP'), 32);
      return {
        tool: name,
        badge: 'GỌI MCP',
        targetFile: '',
        headline: `Đang gọi ${tName}`,
      };
    }
    case 'search_web': {
      const q = shortSnippet(args.query || '', 44);
      return {
        tool: name,
        badge: 'TRA CỨU WEB',
        targetFile: '',
        headline: q ? `Tìm: ${q}` : 'Đang tra cứu mã nguồn mở',
      };
    }
    case 'send_message':
    case 'post_message':
      return {
        tool: name,
        badge: 'NHẮN ĐỘI',
        targetFile: '',
        headline: 'Đang gửi tin phối hợp cho đồng đội',
      };
    case 'read_board':
      return {
        tool: name,
        badge: 'BẢNG SWARM',
        targetFile: '',
        headline: 'Đang đọc bảng phân việc Swarm',
      };
    case 'swarm_wait':
      return {
        tool: name,
        badge: 'ĐỢI ĐỒNG ĐỘI',
        targetFile: '',
        headline: 'Đang chờ các worker báo kết quả',
      };
    default:
      if (!name || name === 'update_focus' || name === 'update_steps') return null;
      return {
        tool: name,
        badge: 'THAO TÁC',
        targetFile: fileArg,
        headline: fileArg ? `${shortSnippet(name, 24)} · ${fileArg}` : `Đang gọi ${shortSnippet(name, 28)}`,
      };
  }
}

function inspectConversationTail(brainRoot, convId) {
  const trFile = resolveSafeBrainPath(brainRoot, convId, '.system_generated', 'logs', 'transcript.jsonl');
  const mtimeMs = safeStatMtime(trFile);
  if (!mtimeMs) return null;

  const lines = readTailLines(trFile, 98304);
  if (!lines.length) return null;

  let model = '';
  let lastAction = null;
  let lastThought = '';
  let lastContent = '';
  let stepIndex = 0;
  let isSubagent = false;
  let sawInput = false;

  for (let i = lines.length - 1; i >= 0; i--) {
    let obj;
    try {
      obj = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;
    if (!stepIndex && typeof obj.step_index === 'number') stepIndex = obj.step_index;

    if (obj.type === 'USER_INPUT' && !sawInput) {
      sawInput = true;
      const raw = typeof obj.content === 'string' ? obj.content : '';
      if (raw.includes('<original_task>')) isSubagent = true;
    }

    if (obj.type === 'PLANNER_RESPONSE') {
      if (!model && obj.model) model = String(obj.model);
      if (!lastThought && (obj.thinking || obj.thought)) {
        lastThought = shortSnippet(obj.thinking || obj.thought, 105);
      }
      if (!lastContent && typeof obj.content === 'string' && obj.content.trim()) {
        lastContent = shortSnippet(obj.content, 110);
      }
      if (!lastAction && Array.isArray(obj.tool_calls) && obj.tool_calls.length) {
        for (let k = obj.tool_calls.length - 1; k >= 0; k--) {
          const sum = summarizeToolCall(obj.tool_calls[k]);
          if (sum) {
            lastAction = sum;
            break;
          }
        }
        if (!lastAction) {
          const focusCall = obj.tool_calls.find((c) => c && c.name === 'update_focus');
          if (focusCall && focusCall.args && focusCall.args.focus) {
            lastAction = {
              tool: 'update_focus',
              badge: 'ĐANG XỬ LÝ',
              targetFile: '',
              headline: shortSnippet(focusCall.args.focus, 70),
            };
          }
        }
      }
      if (model && (lastAction || lastContent || lastThought)) break;
    }
  }

  const ageMs = Math.max(0, Date.now() - mtimeMs);
  return {
    convId,
    mtimeMs,
    ageMs,
    stepIndex,
    model,
    isSubagent,
    action: lastAction,
    detail: lastContent || lastThought || '',
  };
}

function hashSlot(id) {
  let h = 0;
  const s = String(id || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

function collectLiveAgents({
  brainRoot = process.env.AGY_BRAIN_ROOT || DEFAULT_BRAIN_ROOT,
  activeWindowMs = 12 * 60 * 1000,
  excludeConvIds = new Set(),
} = {}) {
  if (!brainRoot || !fs.existsSync(brainRoot)) return { swarmTitle: '', agents: [] };

  const now = Date.now();
  const entries = [];
  try {
    for (const d of fs.readdirSync(brainRoot, { withFileTypes: true })) {
      if (!d.isDirectory() || !CONV_ID_RE.test(d.name)) continue;
      if (excludeConvIds && excludeConvIds.has(d.name)) continue;
      const trFile = resolveSafeBrainPath(brainRoot, d.name, '.system_generated', 'logs', 'transcript.jsonl');
      const membersFile = resolveSafeBrainPath(brainRoot, d.name, '.system_generated', 'swarm', 'members.json');
      const boardFile = resolveSafeBrainPath(brainRoot, d.name, '.system_generated', 'swarm', 'board.jsonl');
      const mt = Math.max(safeStatMtime(trFile), safeStatMtime(membersFile), safeStatMtime(boardFile));
      if (mt > 0 && now - mt <= activeWindowMs) {
        entries.push({ convId: d.name, mtimeMs: mt, hasSwarm: Boolean(membersFile && fs.existsSync(membersFile)) });
      }
    }
  } catch {
    return { swarmTitle: '', agents: [] };
  }

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const agentsByConv = new Map();
  let swarmTitle = '';

  const swarmEntry = entries.find((e) => e.hasSwarm);
  if (swarmEntry) {
    const membersPath = resolveSafeBrainPath(brainRoot, swarmEntry.convId, '.system_generated', 'swarm', 'members.json');
    const boardPath = resolveSafeBrainPath(brainRoot, swarmEntry.convId, '.system_generated', 'swarm', 'board.jsonl');
    const membersJson = safeReadJson(membersPath) || {};
    swarmTitle = shortSnippet(membersJson.title || '', 72);

    const latestBoardByAgent = new Map();
    for (const line of readTailLines(boardPath, 65536)) {
      try {
        const msg = JSON.parse(line);
        if (msg && msg.agent && msg.text) {
          latestBoardByAgent.set(String(msg.agent), shortSnippet(msg.text, 100));
        }
      } catch {
        // ignore
      }
    }

    const rawMembers = membersJson.members && typeof membersJson.members === 'object' ? membersJson.members : {};
    for (const [memberName, info] of Object.entries(rawMembers)) {
      if (!info || info.killed) continue;
      const rawMemberConv = memberName === 'coordinator' ? swarmEntry.convId : info.conversation_id || null;
      const mConvId = rawMemberConv && CONV_ID_RE.test(String(rawMemberConv)) ? String(rawMemberConv) : null;
      const tail = mConvId ? inspectConversationTail(brainRoot, mConvId) : null;
      const ageMs = tail ? tail.ageMs : now - swarmEntry.mtimeMs;
      const phase = String(info.phase || '').toUpperCase();
      const wakeMode = String(info.wake_mode || '').toLowerCase();
      const tailRecent = Boolean(tail && tail.ageMs < 40000);
      const isWaitingWaitTool = Boolean(tail && tail.action && tail.action.tool === 'swarm_wait');
      const isWorking =
        memberName === 'monitor'
          ? Boolean(tail && tail.ageMs < 15000 && !isWaitingWaitTool)
          : (phase === 'RUNNING' && wakeMode === 'working') || (tailRecent && !isWaitingWaitTool);
      if (!isWorking && memberName === 'monitor') continue;

      const slot = hashSlot(memberName);
      const color = PALETTE[slot % PALETTE.length];
      const act = tail && tail.action ? tail.action : null;
      const boardNote = latestBoardByAgent.get(memberName) || '';
      const isDonePost = /^\[done\]/i.test(boardNote);

      const headline = act
        ? act.headline
        : isDonePost
        ? 'Đã chốt xong phần việc!'
        : isWorking
        ? 'Đang phân tích & xử lý...'
        : 'Đang trực chờ lệnh trên Swarm';

      const detail = (tail && tail.detail) || boardNote || '';
      const pos = isWorking
        ? zoneForTarget(act && act.targetFile, act && act.tool, slot)
        : { zone: 'dock', nx: 0.72 + ((slot % 3) - 1) * 0.08, ny: 0.84 };

      const key = mConvId || `swarm:${memberName}`;
      agentsByConv.set(key, {
        id: key,
        isSwarmMember: true,
        handle: `@${shortSnippet(memberName, 24)}`,
        role: memberName === 'coordinator' ? 'Điều phối chính' : 'Swarm Worker',
        model: shortModelLabel(info.applied_model || info.model || (tail && tail.model) || ''),
        rawModel: shortSnippet(info.applied_model || info.model || (tail && tail.model) || '', 64),
        color: color.hex,
        glow: color.glow,
        working: Boolean(isWorking),
        badge: act ? act.badge : isWorking ? 'ĐANG CÀY' : 'TRỰC CHỜ',
        targetFile: (act && act.targetFile) || '',
        headline,
        detail,
        stepIndex: (tail && tail.stepIndex) || 0,
        ageMs,
        nx: Math.min(0.88, Math.max(0.08, pos.nx)),
        ny: Math.min(0.88, Math.max(0.1, pos.ny)),
      });
    }
  }

  for (const e of entries.slice(0, 8)) {
    if (agentsByConv.has(e.convId) || e.hasSwarm) continue;
    const tail = inspectConversationTail(brainRoot, e.convId);
    if (!tail || tail.ageMs > 90 * 1000) continue;
    if (tail.action && (tail.action.tool === 'swarm_wait' || tail.action.tool === 'read_board')) continue;

    const slot = hashSlot(e.convId);
    const color = PALETTE[slot % PALETTE.length];
    const isWorking = tail.ageMs < 30000;
    const act = tail.action;
    const pos = isWorking
      ? zoneForTarget(act && act.targetFile, act && act.tool, slot)
      : { zone: 'dock', nx: 0.72 + ((slot % 3) - 1) * 0.08, ny: 0.84 };

    agentsByConv.set(e.convId, {
      id: e.convId,
      isSwarmMember: false,
      handle: tail.isSubagent ? `@subagent-${e.convId.slice(0, 4)}` : `@chat-${e.convId.slice(0, 4)}`,
      role: tail.isSubagent ? 'Subagent' : 'Phiên chính',
      model: shortModelLabel(tail.model),
      rawModel: shortSnippet(tail.model, 64),
      color: color.hex,
      glow: color.glow,
      working: isWorking,
      badge: act ? act.badge : isWorking ? 'ĐANG CÀY' : 'VỪA XONG',
      targetFile: (act && act.targetFile) || '',
      headline: act ? act.headline : isWorking ? 'Đang suy nghĩ...' : 'Vừa cập nhật phản hồi',
      detail: tail.detail || '',
      stepIndex: tail.stepIndex || 0,
      ageMs: tail.ageMs,
      nx: Math.min(0.88, Math.max(0.08, pos.nx)),
      ny: Math.min(0.88, Math.max(0.1, pos.ny)),
    });
  }

  const agents = [...agentsByConv.values()].sort((a, b) => {
    if (Boolean(a.isSwarmMember) !== Boolean(b.isSwarmMember)) return a.isSwarmMember ? -1 : 1;
    if (a.working !== b.working) return a.working ? -1 : 1;
    return a.ageMs - b.ageMs;
  });

  return { swarmTitle, agents: agents.slice(0, 6) };
}

module.exports = { collectLiveAgents, redact, shortSnippet, resolveSafeBrainPath };
