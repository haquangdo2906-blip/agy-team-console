'use strict';

const store = require('../lib/store');
const swarm = require('../lib/swarm');
const lsDaemonRegistry = require('../providers/ls-daemon-registry');

let defaultEventBus = null;
try {
  defaultEventBus = require('../core/event-bus');
} catch {
  defaultEventBus = null;
}

function isRunningRunState(runState) {
  if (typeof runState !== 'string') return false;
  return /running|in_progress|active|streaming|generating/i.test(runState);
}

function isIdleRunState(runState) {
  if (typeof runState !== 'string') return false;
  return /idle|done|completed|finished|stopped|success|failed|cancelled/i.test(runState);
}

function createSessionWatcher(deps = {}) {
  const storeImpl = deps.store || store;
  const swarmImpl = deps.swarm || swarm;
  const lsImpl = deps.lsDaemonRegistry || deps.ag || lsDaemonRegistry;
  const eventBusImpl = deps.eventBus !== undefined ? deps.eventBus : defaultEventBus;
  const onEvent = typeof deps.onEvent === 'function' ? deps.onEvent : null;
  const intervalMs = Number.isFinite(deps.intervalMs) && deps.intervalMs > 0 ? Number(deps.intervalMs) : 5000;
  const brainRoot = deps.brainRoot || swarm.DEFAULT_BRAIN_ROOT;
  const daemonDir = typeof deps.daemonDir === 'string' && deps.daemonDir.trim() ? deps.daemonDir.trim() : null;
  const env = deps.env !== undefined ? deps.env : process.env;

  let timer = null;
  let polling = null;
  const trackedState = new Map();

  function publish(payload) {
    try {
      if (eventBusImpl && typeof eventBusImpl.emitStateEvent === 'function') {
        eventBusImpl.emitStateEvent('task:progress', payload);
      } else if (eventBusImpl && typeof eventBusImpl.emit === 'function') {
        eventBusImpl.emit('state:event', { type: 'task:progress', payload });
      }
    } catch {
      // ignore event bus errors
    }
    if (onEvent) {
      try {
        onEvent({ type: 'task:progress', payload });
      } catch {
        // ignore listener errors
      }
    }
  }

  async function resolveDaemonConnection({ daemonPid, email, activeList }) {
    if (Array.isArray(activeList) && activeList.length > 0) {
      if (Number.isInteger(daemonPid) && daemonPid > 0) {
        const byPid = activeList.find((d) => d && d.daemonPid === daemonPid);
        if (byPid) return byPid.conn || byPid;
      }
      if (email) {
        const clean = String(email).trim().toLowerCase();
        const byEmail = activeList.find((d) => d && d.ok && d.email === clean);
        if (byEmail) return byEmail.conn || byEmail;
      }
      return activeList[0].conn || activeList[0];
    }
    if (email && typeof lsImpl.findDaemonByEmail === 'function') {
      const found = await lsImpl.findDaemonByEmail(email, { daemonDir, env }).catch(() => null);
      if (found) return found.conn || found;
    }
    if (typeof lsImpl.resolveConnection === 'function') {
      return lsImpl.resolveConnection(env);
    }
    return null;
  }

  async function pollConversationState(conversationId, { daemonPid = null, email = null, activeList = null } = {}) {
    if (!conversationId || typeof lsImpl.getRunState !== 'function') return null;
    try {
      const conn = await resolveDaemonConnection({ daemonPid, email, activeList });
      if (conn) {
        const res = await lsImpl.getRunState(conversationId, env, conn);
        return res && res.runState ? String(res.runState) : null;
      }
      const res = await lsImpl.getRunState(conversationId, env);
      return res && res.runState ? String(res.runState) : null;
    } catch {
      return null;
    }
  }

  async function pollOnce() {
    if (polling) return polling;
    polling = (async () => {
      const tasks = typeof storeImpl.loadTasks === 'function' ? storeImpl.loadTasks() : [];
      const runningTasks = tasks.filter((t) => t && t.status === 'running');
      if (!runningTasks.length) return [];

      let activeList = null;
      const needsMultiDaemonLookup = runningTasks.some(
        (t) => Array.isArray(t.secondarySessions) && t.secondarySessions.some((s) => s && s.conversationId)
      );
      if ((daemonDir || needsMultiDaemonLookup) && typeof lsImpl.listActiveDaemonsWithIdentity === 'function') {
        activeList = await lsImpl.listActiveDaemonsWithIdentity({ daemonDir, env }).catch(() => null);
      }

      const updates = [];
      for (const task of runningTasks) {
        const prev = trackedState.get(task.id) || {
          sawRunning: false,
          primaryState: null,
          lastSeq: 0,
          secondaryStates: {},
        };

        const sessionChecks = [];
        let nextPrimaryState = prev.primaryState;
        if (task.conversationId) {
          const st = await pollConversationState(task.conversationId, { activeList });
          if (st) {
            nextPrimaryState = st;
            sessionChecks.push(st);
          }
        }

        const nextSecondarySessions = Array.isArray(task.secondarySessions)
          ? task.secondarySessions.map((s) => ({ ...s }))
          : [];
        const nextSecondaryStates = { ...prev.secondaryStates };
        for (const sec of nextSecondarySessions) {
          if (!sec || !sec.conversationId || sec.pushed === false) continue;
          const st = await pollConversationState(sec.conversationId, {
            daemonPid: sec.daemonPid || null,
            email: sec.email || null,
            activeList,
          });
          if (st) {
            sec.runState = st;
            nextSecondaryStates[sec.nickId || sec.conversationId] = st;
            sessionChecks.push(st);
          }
        }

        const swarmProgress =
          task.conversationId && typeof swarmImpl.inspectSwarmProgress === 'function'
            ? swarmImpl.inspectSwarmProgress(brainRoot, task.conversationId, 0)
            : { hasSwarm: false, lastSeq: 0, hasCoordinatorDone: false, activeMembers: 0 };

        const anyRunningNow = sessionChecks.some((st) => isRunningRunState(st));
        const allIdleNow = sessionChecks.length > 0 && sessionChecks.every((st) => isIdleRunState(st));
        const sawRunning = prev.sawRunning || anyRunningNow;
        const completed = (sawRunning && allIdleNow) || Boolean(swarmProgress.hasCoordinatorDone && !anyRunningNow);

        const changed =
          nextPrimaryState !== prev.primaryState ||
          swarmProgress.lastSeq !== prev.lastSeq ||
          JSON.stringify(nextSecondaryStates) !== JSON.stringify(prev.secondaryStates) ||
          completed;

        trackedState.set(task.id, {
          sawRunning,
          primaryState: nextPrimaryState,
          lastSeq: swarmProgress.lastSeq || prev.lastSeq,
          secondaryStates: nextSecondaryStates,
        });

        let finalStatus = task.status;
        if (completed && typeof storeImpl.upsertTask === 'function') {
          finalStatus = 'done';
          const updated = storeImpl.upsertTask({
            ...task,
            status: 'done',
            ...(nextSecondarySessions.length ? { secondarySessions: nextSecondarySessions } : {}),
          });
          if (
            nextSecondarySessions.length &&
            updated &&
            !Array.isArray(updated.secondarySessions) &&
            typeof storeImpl.loadTasks === 'function' &&
            typeof storeImpl.saveTasks === 'function'
          ) {
            try {
              const all = storeImpl.loadTasks();
              const idx = all.findIndex((t) => t && t.id === task.id);
              if (idx >= 0) {
                all[idx] = { ...all[idx], secondarySessions: nextSecondarySessions };
                storeImpl.saveTasks(all);
              }
            } catch {
              // ignore
            }
          }
          trackedState.delete(task.id);
        }

        if (changed) {
          const eventPayload = {
            taskId: task.id,
            status: finalStatus,
            runState: nextPrimaryState,
            conversationId: task.conversationId || null,
            secondarySessions: nextSecondarySessions,
            swarm: swarmProgress.hasSwarm ? swarmProgress : null,
          };
          updates.push(eventPayload);
          publish(eventPayload);
        }
      }
      return updates;
    })().finally(() => {
      polling = null;
    });

    return polling;
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => {
      pollOnce().catch(() => {});
    }, intervalMs);
    if (timer && typeof timer.unref === 'function') {
      timer.unref();
    }
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function isRunning() {
    return Boolean(timer);
  }

  return {
    start,
    stop,
    pollOnce,
    isRunning,
  };
}

module.exports = {
  createSessionWatcher,
  isRunningRunState,
  isIdleRunState,
};
