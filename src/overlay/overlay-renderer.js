'use strict';

(() => {
  const stage = document.getElementById('stage');
  const hudText = document.getElementById('hud-text');
  const hudDot = document.getElementById('hud-dot');
  const flashEl = document.getElementById('flash');

  const actors = new Map();
  let visible = true;
  let flashTimer = null;

  const motionQuery =
    typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  let reduceMotion = Boolean(motionQuery && motionQuery.matches);
  if (motionQuery && typeof motionQuery.addEventListener === 'function') {
    motionQuery.addEventListener('change', (ev) => {
      reduceMotion = Boolean(ev.matches);
    });
  }

  // High-contrast (>= 9.5:1 WCAG AAA) Studio Precision surface pairs keyed by agent-feed palette hex
  const HIGH_CONTRAST_TONES = {
    '#10b981': { tagBg: '#34d399', tagFg: '#04120c', border: '#34d399', pointer: '#34d399' },
    '#06b6d4': { tagBg: '#22d3ee', tagFg: '#041318', border: '#22d3ee', pointer: '#22d3ee' },
    '#8b5cf6': { tagBg: '#c4b5fd', tagFg: '#140b2e', border: '#a78bfa', pointer: '#a78bfa' },
    '#f59e0b': { tagBg: '#fbbf24', tagFg: '#170e02', border: '#fbbf24', pointer: '#fbbf24' },
    '#f43f5e': { tagBg: '#fda4af', tagFg: '#1f060b', border: '#fb7185', pointer: '#fb7185' },
    '#3b82f6': { tagBg: '#93c5fd', tagFg: '#061226', border: '#60a5fa', pointer: '#60a5fa' },
  };

  function resolveAccessibleTone(rawHex) {
    const key = String(rawHex || '').trim().toLowerCase();
    if (HIGH_CONTRAST_TONES[key]) return HIGH_CONTRAST_TONES[key];
    return HIGH_CONTRAST_TONES['#10b981'];
  }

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
    pathEl.setAttribute('stroke', '#f8fafc');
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
    const tone = resolveAccessibleTone(agent.color);
    dom.root.className = `agent-cursor ${agent.working ? 'is-working' : 'is-idle'}`;
    dom.pathEl.setAttribute('fill', tone.pointer);
    dom.pulse.style.backgroundColor = tone.pointer;
    dom.card.style.borderColor = agent.working ? tone.border : 'rgba(255, 255, 255, 0.15)';
    dom.card.style.boxShadow = agent.working
      ? '0 6px 14px rgba(0, 0, 0, 0.44)'
      : '0 4px 10px rgba(0, 0, 0, 0.34)';
    dom.tag.style.backgroundColor = tone.tagBg;
    dom.tag.style.color = tone.tagFg;
    dom.tag.textContent = agent.handle;
    dom.model.textContent = agent.model;
    dom.badge.textContent =
      agent.stepIndex && Number(agent.stepIndex) > 0 ? `${agent.badge} · #${agent.stepIndex}` : agent.badge;
    dom.headline.textContent = agent.headline;
    dom.detail.textContent = agent.detail || '';
    dom.detail.hidden = !agent.detail;
  }

  function applySnapshot(payload) {
    const list = payload && Array.isArray(payload.agents) ? payload.agents : [];
    const swarmTitle = payload && typeof payload.swarmTitle === 'string' ? payload.swarmTitle.trim() : '';
    const seen = new Set();
    const vw = window.innerWidth || 1440;
    const vh = window.innerHeight || 900;

    list.forEach((agent, idx) => {
      seen.add(agent.id);
      const tx = Math.min(vw - 348, Math.max(28, agent.nx * vw));
      const ty = Math.min(vh - 154, Math.max(32, agent.ny * vh));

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
    const prefix = swarmTitle ? `AGY Live · ${swarmTitle}` : 'AGY Live';
    if (!visible) {
      hudText.textContent = `${prefix} · Tạm ẩn (${list.length} agent)`;
      hudDot.className = 'hud-dot paused';
    } else if (list.length === 0) {
      hudText.textContent = 'AGY Live · Đang trực chờ agent chạy';
      hudDot.className = 'hud-dot paused';
    } else {
      hudText.textContent = `${prefix} · ${workingCount}/${list.length} agent đang thao tác`;
      hudDot.className = workingCount > 0 ? 'hud-dot' : 'hud-dot paused';
    }
  }

  function tick(nowMs) {
    const t = nowMs * 0.001;
    for (const st of actors.values()) {
      let goalX = st.tx;
      let goalY = st.ty;
      if (!reduceMotion) {
        const wobbleX = st.working
          ? Math.sin(t * 1.9 + st.phaseSeed) * 16 + Math.cos(t * 3.1 + st.phaseSeed) * 5
          : Math.sin(t * 0.6 + st.phaseSeed) * 2.5;
        const wobbleY = st.working
          ? Math.cos(t * 1.5 + st.phaseSeed) * 11 + Math.sin(t * 2.7 + st.phaseSeed) * 4
          : Math.cos(t * 0.5 + st.phaseSeed) * 1.8;
        goalX += wobbleX;
        goalY += wobbleY;
      }
      const ease = reduceMotion ? 0.35 : 0.085;
      st.x += (goalX - st.x) * ease;
      st.y += (goalY - st.y) * ease;
      st.dom.root.style.transform = `translate3d(${st.x.toFixed(1)}px, ${st.y.toFixed(1)}px, 0)`;
    }
    requestAnimationFrame(tick);
  }

  if (window.overlayApi) {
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
  }

  requestAnimationFrame(tick);
})();
