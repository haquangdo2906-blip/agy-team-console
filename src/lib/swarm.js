'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_BRAIN_ROOT = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const DEFAULT_CONVERSATIONS_ROOT = path.join(os.homedir(), '.gemini', 'antigravity', 'conversations');
const CONV_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;

function isValidConvId(convId) {
  return typeof convId === 'string' && CONV_ID_RE.test(convId);
}

function extractConvIdFromPath(inputPath) {
  if (!inputPath || typeof inputPath !== 'string') return null;
  const trimmed = inputPath.trim();
  if (!trimmed) return null;
  const base = path.basename(trimmed);
  const m = base.match(/^([A-Za-z0-9][A-Za-z0-9_-]{0,80})\.(?:db(?:-wal|-shm)?|pb)$/i);
  if (!m) return null;
  const convId = m[1];
  if (!isValidConvId(convId)) return null;
  return {
    convId,
    dir: path.dirname(path.resolve(trimmed)),
  };
}

function cleanPreviewSnippet(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/github_pat_[A-Za-z0-9_]{12,}/g, '••••')
    .replace(/gh[pousr]_[A-Za-z0-9_]{12,}/g, '••••')
    .replace(/sk-(?:proj-)?[A-Za-z0-9_-]{12,}/g, '••••')
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, '••••');
  const firstMeaningful = text
    .split(/\r?\n/)
    .map((l) => l.replace(/^[#>*\-\s]+/, '').trim())
    .find((l) => l.length > 1 && !/^(Task|Additional Context):?$/i.test(l));
  const picked = (firstMeaningful || text).replace(/\s+/g, ' ').trim();
  if (!picked) return '';
  return picked.length > 68 ? `${picked.slice(0, 67)}…` : picked;
}

function inspectBrainConversationMeta(brainRoot, convId) {
  const out = { title: '', isSwarm: false, isSubagent: false, memberCount: 0 };
  if (!brainRoot || !isValidConvId(convId)) return out;

  const sDir = swarmDir(brainRoot, convId);
  if (sDir) {
    const meta = safeReadJson(path.join(sDir, 'swarm.json'));
    const members = safeReadJson(path.join(sDir, 'members.json'));
    if (meta || members) {
      out.isSwarm = true;
      out.memberCount = members && members.members ? Object.keys(members.members).length : 0;
      if (members && typeof members.title === 'string' && members.title.trim()) {
        out.title = cleanPreviewSnippet(members.title);
      }
    }
  }

  const trFile = resolveInsideBrain(brainRoot, convId, '.system_generated', 'logs', 'transcript.jsonl');
  if (trFile && fs.existsSync(trFile)) {
    let fd = null;
    try {
      fd = fs.openSync(trFile, 'r');
      const buf = Buffer.allocUnsafe(262144);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      if (bytesRead > 0) {
        const head = buf.subarray(0, bytesRead).toString('utf8');
        const userReq = head.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
        if (userReq && userReq[1]) {
          if (!out.title) out.title = cleanPreviewSnippet(userReq[1]);
        } else {
          const subTask = head.match(/<original_task>([\s\S]*?)<\/original_task>/);
          if (subTask && subTask[1]) {
            out.isSubagent = true;
            if (!out.title) out.title = cleanPreviewSnippet(subTask[1]);
          }
        }
      }
    } catch {
      // ignore unreadable transcript header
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

  if (!out.title) {
    const taskMd = resolveInsideBrain(brainRoot, convId, 'task.md');
    if (taskMd && fs.existsSync(taskMd)) {
      try {
        const rawTask = fs.readFileSync(taskMd, 'utf8').slice(0, 4096);
        out.title = cleanPreviewSnippet(rawTask);
      } catch {
        // ignore
      }
    }
  }

  return out;
}

function listAgConversations(convRoot = DEFAULT_CONVERSATIONS_ROOT, brainRoot = DEFAULT_BRAIN_ROOT, limit = 50) {
  const maxItems = Number.isFinite(limit) && limit > 0 ? Math.min(200, Math.floor(limit)) : 50;
  const byId = new Map();

  if (convRoot && typeof convRoot === 'string' && fs.existsSync(convRoot)) {
    try {
      for (const entry of fs.readdirSync(convRoot, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const parsed = extractConvIdFromPath(entry.name);
        if (!parsed) continue;
        const full = path.join(convRoot, entry.name);
        const mt = mtimeOf(full);
        const prev = byId.get(parsed.convId);
        if (!prev || mt > prev.mtimeMs) {
          byId.set(parsed.convId, { convId: parsed.convId, mtimeMs: mt });
        }
      }
    } catch {
      // ignore unreadable dir
    }
  }

  if (byId.size === 0 && brainRoot && typeof brainRoot === 'string' && fs.existsSync(brainRoot)) {
    for (const s of listSwarmSessions(brainRoot)) {
      const mt = s.updatedAt ? Date.parse(s.updatedAt) || 0 : 0;
      byId.set(s.convId, { convId: s.convId, mtimeMs: mt });
    }
  }

  const candidates = [...byId.values()]
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, Math.max(maxItems * 2, 60));

  const enriched = candidates.map((c) => {
    const meta = inspectBrainConversationMeta(brainRoot, c.convId);
    const shortId = c.convId.slice(0, 8);
    return {
      convId: c.convId,
      title: meta.title || `Chat ${shortId}`,
      updatedAt: c.mtimeMs ? new Date(c.mtimeMs).toISOString() : null,
      mtimeMs: c.mtimeMs,
      isSwarm: meta.isSwarm,
      isSubagent: meta.isSubagent,
      memberCount: meta.memberCount,
    };
  });

  enriched.sort((a, b) => {
    if (a.isSubagent !== b.isSubagent) return a.isSubagent ? 1 : -1;
    return b.mtimeMs - a.mtimeMs;
  });

  return enriched.slice(0, maxItems).map(({ mtimeMs: _m, ...rest }) => rest);
}

function resolveInsideBrain(brainRoot, convId, ...subparts) {
  if (!brainRoot || typeof brainRoot !== 'string' || !isValidConvId(convId)) return null;
  const rootResolved = path.resolve(brainRoot);
  const prefix = rootResolved.endsWith(path.sep) ? rootResolved : rootResolved + path.sep;
  const resolved = path.resolve(rootResolved, convId, ...subparts);
  if (!resolved.startsWith(prefix)) return null;
  return resolved;
}

function swarmDir(brainRoot, convId) {
  return resolveInsideBrain(brainRoot, convId, '.system_generated', 'swarm');
}

function safeReadJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function mtimeOf(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

function listSwarmSessions(brainRoot = DEFAULT_BRAIN_ROOT) {
  if (!brainRoot || !fs.existsSync(brainRoot)) return [];
  const sessions = [];
  for (const entry of fs.readdirSync(brainRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = swarmDir(brainRoot, entry.name);
    if (!dir) continue;
    const meta = safeReadJson(path.join(dir, 'swarm.json'));
    if (!meta) continue;
    const members = safeReadJson(path.join(dir, 'members.json')) || {};
    const mtime = Math.max(mtimeOf(path.join(dir, 'board.jsonl')), mtimeOf(path.join(dir, 'members.json')));
    sessions.push({
      convId: entry.name,
      title: members.title || '(chưa đặt tên)',
      createdAt: meta.created_at || null,
      updatedAt: mtime ? new Date(mtime).toISOString() : null,
      memberCount: members.members ? Object.keys(members.members).length : 0,
    });
  }
  sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return sessions;
}

function readMembers(brainRoot, convId) {
  const dir = swarmDir(brainRoot, convId);
  if (!dir) return { title: null, members: [] };
  const json = safeReadJson(path.join(dir, 'members.json'));
  if (!json || !json.members) return { title: null, members: [] };
  const members = Object.entries(json.members).map(([name, m]) => ({
    name,
    conversationId: m.conversation_id || null,
    role: m.role || '',
    model: m.applied_model || m.model || m.desired_model || '',
    phase: m.phase || '',
    killed: Boolean(m.killed),
    lastReadSeq: m.last_read_seq ?? null,
  }));
  return { title: json.title || null, members };
}

function parseBoardText(text, sinceSeq = 0) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line);
      if (typeof m.seq === 'number' && m.seq > sinceSeq) {
        out.push({ seq: m.seq, agent: m.agent || '?', text: String(m.text || ''), time: m.time || null });
      }
    } catch {
      // skip malformed line
    }
  }
  out.sort((a, b) => a.seq - b.seq);
  return out;
}

function readBoard(brainRoot, convId, sinceSeq = 0) {
  const dir = swarmDir(brainRoot, convId);
  if (!dir) return [];
  const file = path.join(dir, 'board.jsonl');
  if (!fs.existsSync(file)) return [];
  return parseBoardText(fs.readFileSync(file, 'utf8'), sinceSeq);
}

function pickText(obj) {
  if (obj == null) return '';
  if (typeof obj === 'string') return obj;
  for (const key of ['text', 'content', 'message', 'output', 'response']) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) return v;
    if (Array.isArray(v)) {
      const joined = v.map((x) => (typeof x === 'string' ? x : x && typeof x.text === 'string' ? x.text : '')).filter(Boolean).join('\n');
      if (joined.trim()) return joined;
    }
    if (v && typeof v === 'object') {
      const nested = pickText(v);
      if (nested) return nested;
    }
  }
  return '';
}

function formatTranscriptEntry(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.type === 'SYSTEM_MESSAGE' || obj.source === 'SYSTEM') return null;
  if (obj.type === 'USER_INPUT' || obj.source === 'USER_EXPLICIT') {
    const raw = pickText(obj);
    const m = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
    const cleaned = (m ? m[1] : raw).trim();
    return cleaned ? { kind: 'user', text: cleaned.slice(0, 2000) } : null;
  }
  if (obj.type === 'PLANNER_RESPONSE') {
    const kind = obj.model ? `model · ${obj.model}` : 'model';
    const parts = [];
    if (typeof obj.thinking === 'string' && obj.thinking.trim()) {
      parts.push(`[Suy nghĩ] ${obj.thinking.trim()}`);
    } else if (typeof obj.thought === 'string' && obj.thought.trim()) {
      parts.push(`[Suy nghĩ] ${obj.thought.trim()}`);
    }
    const content = typeof obj.content === 'string' && obj.content.trim() ? obj.content.trim() : pickText(obj).trim();
    if (content) parts.push(content);
    if (Array.isArray(obj.tool_calls) && obj.tool_calls.length) {
      const calls = obj.tool_calls
        .map((tc) => `${tc && tc.name ? tc.name : '?'}(${tc && tc.args && typeof tc.args === 'object' ? Object.keys(tc.args).join(', ') : ''})`)
        .join(', ');
      parts.push(`[Gọi tool] ${calls}`);
    }
    const text = parts.join('\n').slice(0, 2000);
    return text ? { kind, text } : null;
  }
  const text = pickText(obj).trim().slice(0, 2000);
  if (!text) return null;
  return { kind: String(obj.type || obj.role || obj.source || obj.kind || 'entry'), text };
}

function readTranscriptTail(brainRoot, convId, n = 40) {
  const file = resolveInsideBrain(brainRoot, convId, '.system_generated', 'logs', 'transcript.jsonl');
  if (!file || !fs.existsSync(file)) return [];
  const limit = Number.isFinite(n) ? Math.floor(n) : 40;
  if (limit <= 0) return [];
  try {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    const out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const entry = formatTranscriptEntry(JSON.parse(line));
        if (entry) out.push(entry);
      } catch {
        // skip malformed line
      }
    }
    out.reverse();
    return out;
  } catch {
    return [];
  }
}

function parseBoardTimeMs(rawTime) {
  if (!rawTime || typeof rawTime !== 'string') return NaN;
  const trimmed = rawTime.trim();
  if (!trimmed) return NaN;
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) return parsed;
  return NaN;
}

function inspectSwarmProgress(brainRoot, convId, sinceSeq = 0, opts = {}) {
  const out = {
    hasSwarm: false,
    title: null,
    memberCount: 0,
    activeMembers: 0,
    lastSeq: 0,
    hasCoordinatorDone: false,
    latestUpdate: null,
  };
  const dir = swarmDir(brainRoot, convId);
  if (!dir) return out;
  const meta = safeReadJson(path.join(dir, 'swarm.json'));
  const membersData = safeReadJson(path.join(dir, 'members.json'));
  if (!meta && !membersData) return out;

  out.hasSwarm = true;
  if (membersData && typeof membersData.title === 'string' && membersData.title.trim()) {
    out.title = cleanPreviewSnippet(membersData.title);
  }
  const memberEntries = membersData && membersData.members ? Object.values(membersData.members) : [];
  out.memberCount = memberEntries.length;
  out.activeMembers = memberEntries.filter((m) => m && !m.killed && m.phase !== 'done').length;

  const minTimeRaw = opts && (opts.minTime || opts.runStartedAt);
  const minTimeMs = minTimeRaw ? Date.parse(String(minTimeRaw)) : NaN;
  const hasMinTime = Number.isFinite(minTimeMs);

  const board = readBoard(brainRoot, convId, sinceSeq);
  if (board.length > 0) {
    const last = board[board.length - 1];
    out.lastSeq = last.seq;
    out.latestUpdate = {
      seq: last.seq,
      agent: last.agent,
      text: cleanPreviewSnippet(last.text),
      time: last.time || null,
    };
    out.hasCoordinatorDone = board.some((m) => {
      if (!m || m.agent !== 'coordinator' || !/\[done\]/i.test(String(m.text || ''))) {
        return false;
      }
      if (!hasMinTime) return true;
      const msgMs = parseBoardTimeMs(m.time);
      return Number.isFinite(msgMs) && msgMs >= minTimeMs - 1000;
    });
  }
  return out;
}

module.exports = {
  DEFAULT_BRAIN_ROOT,
  DEFAULT_CONVERSATIONS_ROOT,
  isValidConvId,
  extractConvIdFromPath,
  swarmDir,
  listSwarmSessions,
  listAgConversations,
  readMembers,
  parseBoardText,
  formatTranscriptEntry,
  readBoard,
  readTranscriptTail,
  inspectSwarmProgress,
};
