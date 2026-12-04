'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_BRAIN_ROOT = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const CONV_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;

function isValidConvId(convId) {
  return typeof convId === 'string' && CONV_ID_RE.test(convId);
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

module.exports = {
  DEFAULT_BRAIN_ROOT,
  isValidConvId,
  swarmDir,
  listSwarmSessions,
  readMembers,
  parseBoardText,
  formatTranscriptEntry,
  readBoard,
  readTranscriptTail,
};
