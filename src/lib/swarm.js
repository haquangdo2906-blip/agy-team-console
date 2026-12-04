'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_BRAIN_ROOT = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');

function swarmDir(brainRoot, convId) {
  return path.join(brainRoot, convId, '.system_generated', 'swarm');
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
  if (!fs.existsSync(brainRoot)) return [];
  const sessions = [];
  for (const entry of fs.readdirSync(brainRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = swarmDir(brainRoot, entry.name);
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
  const json = safeReadJson(path.join(swarmDir(brainRoot, convId), 'members.json'));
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
  const file = path.join(swarmDir(brainRoot, convId), 'board.jsonl');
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
    const raw = String(obj.content || '');
    const m = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
    const text = (m ? m[1] : raw).trim().slice(0, 2000);
    return text ? { kind: 'user', text } : null;
  }
  if (obj.type === 'PLANNER_RESPONSE' || Array.isArray(obj.tool_calls) || obj.thinking || obj.thought) {
    const parts = [];
    const thought = String(obj.thinking || obj.thought || '').trim();
    if (thought) parts.push(`[Suy nghĩ] ${thought.slice(0, 600)}`);
    const content = String(obj.content || '').trim();
    if (content) parts.push(content.slice(0, 1400));
    if (Array.isArray(obj.tool_calls) && obj.tool_calls.length) {
      const calls = obj.tool_calls.map((tc) => `${tc.name || '?'}(${tc.args ? Object.keys(tc.args).join(', ') : ''})`).join(', ');
      parts.push(`[Gọi tool] ${calls}`);
    }
    const text = parts.join('\n').trim();
    return text ? { kind: obj.model ? `model · ${obj.model}` : 'model', text } : null;
  }
  const text = pickText(obj).replace(/^(Created At:.*\r?\n|Completed At:.*\r?\n)+/g, '').trim().slice(0, 1200);
  if (!text) return null;
  const kind = obj.type === 'GENERIC' ? 'tool-result' : String(obj.type || obj.role || obj.source || 'entry');
  return { kind, text };
}

function readTranscriptTail(brainRoot, convId, n = 50) {
  const file = path.join(brainRoot, convId, '.system_generated', 'logs', 'transcript.jsonl');
  try {
    const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(-n);
    return lines
      .map((line) => {
        try {
          return formatTranscriptEntry(JSON.parse(line));
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

module.exports = {
  DEFAULT_BRAIN_ROOT,
  listSwarmSessions,
  readMembers,
  parseBoardText,
  readBoard,
  readTranscriptTail,
};
