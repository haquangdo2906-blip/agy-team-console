'use strict';

(() => {
  const stage = document.getElementById('stage');
  const hudText = document.getElementById('hud-text');
  const hudDot = document.getElementById('hud-dot');
  const flashEl = document.getElementById('flash');

  const actors = new Map();
  let visible = true;
  let flashTimer = null;

  function makeCursorNode() {
    const root = document.createElement('div');
    root.className = 'agent-cursor';

    const ptrWrap = document.createElement('div');
    ptrWrap.className = 'cursor-pointer-wrap';

    const pulse = document.createElement('div');
    pulse.className = 'cursor-pulse';

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'cursor-svg');
    const pathEl = document.createElementNS(svgNS, 'path');
    pathEl.setAttribute('d', 'M4 2.5L20.2 10.6L12.6 13.1L9.6 20.6L4 2.5Z');
    pathEl.setAttribute('stroke', '#ffffff');
    pathEl.setAttribute('stroke-width', '1.6');
    pathEl.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(pathEl);

    ptrWrap.append(pulse, svg);

    const card = document.createElement('div');
    card.className = 'cursor-card';

    const head = document.createElement('div');
    head.className = 'cursor-head';

    const tag = document.createElement('span');
    tag.className = 'cursor-tag';

    const model = document.createElement('span');
    model.className = 'cursor-model';

    const badge = document.createElement('span');
    badge.className = 'cursor-badge';

    head.append(tag, model, badge);

    const headline = document.createElement('div');
    headline.className = 'cursor-headline';

    const detail = document.createElement('div');
    detail.className = 'cursor-detail';

    card.append(head, headline, detail);
    root.append(ptrWrap, card);

    return { root, pulse, pathEl, card, tag, model, badge, headline, detail };
  }

  function updateCursorDom(state, agent) {
    const { dom } = state;
    dom.root.className = `agent-cursor ${agent.working ? 'is-working' : 'is-idle'}`;
    dom.pathEl.setAttribute('fill', agent.color);
    dom.pulse.style.background = agent.color;
    dom.card.style.borderColor = agent.working ? agent.color : 'rgba(255,255,255,0.14)';
    dom.card.style.boxShadow = agent.working
      ? `0 10px 28px rgba(0, 0, 0, 0.48), 0 0 18px ${agent.glow}`
      : '0 8px 22px rgba(0, 0, 0, 0.38)';
    dom.tag.style.background = agent.color;
    dom.tag.textContent = agent.handle;
    dom.model.textContent = agent.model;
    dom.badge.textContent = agent.badge;
    dom.headline.textContent = agent.headline;
    dom.detail.textContent = agent.detail || '';
    dom.detail.hidden = !agent.detail;
  }

  function applySnapshot(payload) {
    const list = payload && Array.isArray(payload.agents) ? payload.agents : [];
    const seen = new Set();
    const vw = window.innerWidth || 1440;
    const vh = window.innerHeight || 900;

    list.forEach((agent, idx) => {
      seen.add(agent.id);
      const tx = Math.min(vw - 340, Math.max(28, agent.nx * vw));
      const ty = Math.min(vh - 150, Math.max(32, agent.ny * vh));

      let st = actors.get(agent.id);
      if (!st) {
        const dom = makeCursorNode();
        stage.appendChild(dom.root);
        st = {
          id: agent.id,
          dom,
          x: tx,
          y: ty,
          tx,
          ty,
          phaseSeed: (idx + 1) * 1.7,
          working: agent.working,
        };
        actors.set(agent.id, st);
      } else {
        st.tx = tx;
        st.ty = ty;
        st.working = agent.working;
      }
      updateCursorDom(st, agent);
    });

    for (const [id, st] of actors.entries()) {
      if (!seen.has(id)) {
        st.dom.root.remove();
        actors.delete(id);
      }
    }

    const workingCount = list.filter((a) => a.working).length;
    if (!visible) {
      hudText.textContent = `AG Live Cursors · Tạm ẩn (${list.length} agent)`;
      hudDot.className = 'hud-dot paused';
    } else if (list.length === 0) {
      hudText.textContent = 'AG Live Cursors · Đang trực chờ agent chạy';
      hudDot.className = 'hud-dot paused';
    } else {
      hudText.textContent = `AG Live · ${workingCount}/${list.length} agent đang thao tác`;
      hudDot.className = workingCount > 0 ? 'hud-dot' : 'hud-dot paused';
    }
  }

  function tick(nowMs) {
    const t = nowMs * 0.001;
    for (const st of actors.values()) {
      const wobbleX = st.working ? Math.sin(t * 1.9 + st.phaseSeed) * 18 + Math.cos(t * 3.1 + st.phaseSeed) * 6 : Math.sin(t * 0.6 + st.phaseSeed) * 3;
      const wobbleY = st.working ? Math.cos(t * 1.5 + st.phaseSeed) * 12 + Math.sin(t * 2.7 + st.phaseSeed) * 5 : Math.cos(t * 0.5 + st.phaseSeed) * 2;
      const goalX = st.tx + wobbleX;
      const goalY = st.ty + wobbleY;
      st.x += (goalX - st.x) * 0.085;
      st.y += (goalY - st.y) * 0.085;
      st.dom.root.style.transform = `translate3d(${st.x.toFixed(1)}px, ${st.y.toFixed(1)}px, 0)`;
    }
    requestAnimationFrame(tick);
  }

  window.overlayApi.onSnapshot(applySnapshot);

  window.overlayApi.onVisibility((isVis) => {
    visible = isVis;
    stage.classList.toggle('is-hidden', !visible);
    hudDot.className = visible ? 'hud-dot' : 'hud-dot paused';
  });

  window.overlayApi.onRepoChange((info) => {
    if (!info || !info.file) return;
    flashEl.textContent = `Live cập nhật: ${info.file}`;
    flashEl.hidden = false;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashEl.hidden = true;
    }, 2400);
  });

  requestAnimationFrame(tick);
})();
