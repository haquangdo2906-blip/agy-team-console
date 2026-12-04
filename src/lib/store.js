'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DATA_DIR = process.env.AGY_TEAM_DATA || path.join(os.homedir(), '.agy-team');
const FILES = {
  tasks: path.join(DATA_DIR, 'tasks.json'),
  models: path.join(DATA_DIR, 'models.json'),
};
const STATUSES = ['todo', 'running', 'done'];
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;

function ensureDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  ensureDir();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function providerOf(id) {
  const s = String(id || '').toLowerCase();
  if (s.includes('gpt')) return 'gpt';
  if (s.includes('gemini')) return 'gemini';
  if (s.includes('claude') || s.includes('opus') || s.includes('sonnet')) return 'claude';
  return 'other';
}

function parsePercent(v) {
  if (v == null) return null;
  const n = parseFloat(String(v).replace('%', ''));
  return Number.isFinite(n) ? n : null;
}

/* ---------- models ---------- */

function loadModels() {
  const json = readJson(FILES.models, null);
  if (!json) return { path: FILES.models, capturedAt: null, models: [] };
  return {
    path: FILES.models,
    capturedAt: json.capturedAt || null,
    models: (json.models || []).map((m) => ({
      id: m.id,
      displayName: m.displayName || m.id,
      provider: providerOf(m.id),
      quotaRemaining: m.quotaRemaining ?? null,
      quotaPercent: parsePercent(m.quotaRemaining),
      quotaResets: m.quotaResets || null,
      weeklyRemaining: m.weeklyRemaining ?? null,
      weeklyPercent: parsePercent(m.weeklyRemaining),
      weeklyResets: m.weeklyResets || null,
    })),
  };
}

/**
 * Only models that can take work right now: quota > 0 (or unknown) and, for GPT,
 * at least one connected ChatGPT account in the agy-byom pool.
 */
function availableModels(models, { gptConnected = true } = {}) {
  return models.filter((m) => {
    if (m.quotaPercent !== null && m.quotaPercent <= 0) return false;
    if (m.weeklyPercent != null && m.weeklyPercent <= 0) return false;
    if (m.provider === 'gpt' && !gptConnected) return false;
    return true;
  });
}

/* ---------- tasks ---------- */

function newId() {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function agentName(provider, index) {
  return `${provider}-${index + 1}`.slice(0, 24);
}

function normalizeAgent(a, i) {
  const model = String(a.model || '').trim();
  const provider = providerOf(model);
  let name = String(a.name || '').trim().toLowerCase();
  if (!NAME_RE.test(name)) name = agentName(provider, i);
  return { name, model, mission: String(a.mission || '').trim() };
}

function uniqueAgentNames(agents) {
  const seen = new Map();
  return agents.map((a) => {
    let name = a.name;
    if (seen.has(name)) {
      let n = seen.get(name) + 1;
      while (seen.has(`${a.name}-${n}`)) n++;
      seen.set(a.name, n);
      name = `${a.name}-${n}`.slice(0, 24);
    }
    seen.set(name, seen.get(name) || 1);
    return { ...a, name };
  });
}

function normalizeTask(t) {
  const agents = uniqueAgentNames((Array.isArray(t.agents) ? t.agents : []).map(normalizeAgent));
  return {
    id: t.id || newId(),
    title: String(t.title || '').trim(),
    project: String(t.project || '').trim(),
    goal: String(t.goal || '').trim(),
    agents,
    codexReview: t.codexReview !== false,
    status: STATUSES.includes(t.status) ? t.status : 'todo',
    conversationId: t.conversationId || null,
    createdAt: t.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function validateTask(t, availableIds = null) {
  const errors = [];
  if (!t.title) errors.push('Đặt tên cho việc.');
  if (!t.project) errors.push('Chọn thư mục app / project.');
  else if (!fs.existsSync(t.project)) errors.push('Thư mục project không tồn tại.');
  if (!t.agents.length) errors.push('Thêm ít nhất 1 agent.');
  t.agents.forEach((a, i) => {
    if (!a.model) errors.push(`Agent ${i + 1}: chưa chọn model.`);
    else if (availableIds && !availableIds.has(a.model)) errors.push(`Agent ${i + 1}: ${a.model} đang hết lượt hoặc chưa đăng nhập.`);
    if (!a.mission) errors.push(`Agent ${i + 1}: chưa ghi nhiệm vụ.`);
  });
  return { ok: errors.length === 0, errors };
}

function loadTasks() {
  const json = readJson(FILES.tasks, { tasks: [] });
  return (json.tasks || []).map((t) => ({ ...normalizeTask(t), updatedAt: t.updatedAt || null }));
}

function saveTasks(tasks) {
  writeJson(FILES.tasks, { version: 2, tasks });
  return tasks;
}

function upsertTask(task) {
  const tasks = loadTasks();
  const t = normalizeTask(task);
  const i = tasks.findIndex((x) => x.id === t.id);
  if (i >= 0) tasks[i] = t;
  else tasks.unshift(t);
  saveTasks(tasks);
  return t;
}

function deleteTask(id) {
  saveTasks(loadTasks().filter((t) => t.id !== id));
  return true;
}

module.exports = {
  DATA_DIR,
  FILES,
  STATUSES,
  NAME_RE,
  providerOf,
  parsePercent,
  loadModels,
  availableModels,
  normalizeTask,
  validateTask,
  loadTasks,
  saveTasks,
  upsertTask,
  deleteTask,
  writeJson,
};
