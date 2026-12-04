'use strict';

function getLsInfo(env = process.env) {
  return {
    available: Boolean(env.ANTIGRAVITY_LS_ADDRESS && env.ANTIGRAVITY_CSRF_TOKEN),
    projectId: env.ANTIGRAVITY_PROJECT_ID || null,
  };
}

async function callLs(method, body, env = process.env) {
  const info = getLsInfo(env);
  if (!info.available) throw new Error('Không có kết nối Antigravity (app không được khởi động từ Antigravity).');
  const res = await fetch(`http://${env.ANTIGRAVITY_LS_ADDRESS}/product.v1.ConversationService/${method}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': env.ANTIGRAVITY_CSRF_TOKEN,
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

module.exports = { getLsInfo, callLs, ping, createConversation, getRunState };
