'use strict';

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isLoopbackLsAddress(addr) {
  if (typeof addr !== 'string') return false;
  const trimmed = addr.trim();
  if (!trimmed || trimmed !== addr) return false;
  if (/[\s/?#@\\]/.test(addr)) return false;

  const colonIdx = addr.lastIndexOf(':');
  if (colonIdx <= 0) return false;
  const rawHost = addr.slice(0, colonIdx).toLowerCase();
  const rawPort = addr.slice(colonIdx + 1);
  if (!ALLOWED_LOOPBACK_HOSTS.has(rawHost)) return false;
  if (!/^\d{1,5}$/.test(rawPort)) return false;

  const portNum = Number(rawPort);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535 || String(portNum) !== rawPort) {
    return false;
  }

  let u;
  try {
    u = new URL(`http://${addr}`);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:') return false;
  if (!ALLOWED_LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) return false;
  if (u.username || u.password) return false;
  if (u.pathname !== '/' || u.search || u.hash) return false;

  const parsedPort = u.port ? Number(u.port) : rawPort === '80' ? 80 : NaN;
  if (!Number.isInteger(parsedPort) || parsedPort !== portNum) return false;

  return true;
}

function getLsInfo(env = process.env) {
  const validAddr = Boolean(env && isLoopbackLsAddress(env.ANTIGRAVITY_LS_ADDRESS));
  const hasToken = Boolean(env && typeof env.ANTIGRAVITY_CSRF_TOKEN === 'string' && env.ANTIGRAVITY_CSRF_TOKEN.trim());
  return {
    available: validAddr && hasToken,
    projectId: (env && env.ANTIGRAVITY_PROJECT_ID) || null,
  };
}

async function callLs(method, body, env = process.env) {
  if (!method || typeof method !== 'string' || !/^[A-Za-z0-9_]+$/.test(method)) {
    throw new Error('Phương thức Antigravity LS không hợp lệ.');
  }
  const addr = env && env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = env && env.ANTIGRAVITY_CSRF_TOKEN;
  if (!isLoopbackLsAddress(addr) || !csrf || typeof csrf !== 'string' || !csrf.trim()) {
    throw new Error('Không có kết nối Antigravity hợp lệ (địa chỉ LS không phải loopback hoặc thiếu CSRF token).');
  }
  const targetUrl = new URL(`/product.v1.ConversationService/${method}`, `http://${addr}`).toString();
  const res = await fetch(targetUrl, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': csrf,
    },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

async function ping(env = process.env) {
  try {
    const r = await callLs('ListConversations', { pageSize: 1 }, env);
    return { ok: true, count: Array.isArray(r.conversations) ? r.conversations.length : 0 };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function createConversation({ title, model, prompt }, env = process.env) {
  const info = getLsInfo(env);
  const body = { title, model, tags: ['agy-team-console'], prompt: [{ text: prompt }] };
  if (info.projectId) body.projectId = info.projectId;
  const r = await callLs('CreateConversation', body, env);
  return { id: r.conversation && r.conversation.id, conversation: r.conversation || null };
}

async function getRunState(conversationId, env = process.env) {
  const r = await callLs('GetConversation', { conversationId }, env);
  return {
    runState: r.state ? r.state.runState : null,
    summary: r.state ? r.state.summary : null,
    title: r.annotations ? r.annotations.title : null,
  };
}

module.exports = { isLoopbackLsAddress, getLsInfo, callLs, ping, createConversation, getRunState };
