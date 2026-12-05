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

function makeTrackedStateKey(task) {
  const id = String((task && task.id) || '');
  const rv = task && task.runVersion !== undefined && task.runVersion !== null ? String(task.runVersion) : 'null';
  const upd = task && task.updatedAt !== undefined && task.updatedAt !== null ? String(task.updatedAt) : 'null';
  return `${id}::v${rv}::u${upd}`;
}

function purgeOtherTrackedKeysForTask(trackedState, taskId, activeKey) {
  const prefix = `${String(taskId || '')}::`;
  for (const key of trackedState.keys()) {
    if (key.startsWith(prefix) && key !== activeKey) {
      trackedState.delete(key);
    }
  }
}

function isTaskSnapshotStillCurrent(storeImpl, snapshotTask) {
  if (!storeImpl || typeof storeImpl.loadTasks !== 'function') return true;
  const tasks = storeImpl.loadTasks();
  const latest = Array.isArray(tasks) ? tasks.find((t) => t && t.id === snapshotTask.id) : null;
  if (!latest || latest.status !== 'running') return false;
  const snapRunVer = snapshotTask.runVersion ?? null;
  const latestRunVer = latest.runVersion ?? null;
  const snapUpdated = snapshotTask.updatedAt ?? null;
  const latestUpdated = latest.updatedAt ?? null;
  return snapRunVer === latestRunVer && snapUpdated === latestUpdated;
}

function parseTimestampMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw >= 1e12 ? raw : raw * 1000;
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw.trim());
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return 0;
}

function didSessionUpdateAfterDispatch(runMeta, sessionObj, task) {
  if (!runMeta || typeof runMeta !== 'object') return false;
  if (runMeta.completedAfterDispatch === true) return true;
  const updateMs = parseTimestampMs(runMeta.updateTime || runMeta.updatedAt);
  if (updateMs <= 0) return false;
  const baselineMs = parseTimestampMs(
    (sessionObj && (sessionObj.baselineUpdateTime || sessionObj.dispatchedAt)) || (task && task.runStartedAt)
  );
  if (baselineMs <= 0) return false;
  return updateMs > baselineMs;
}

function isRunningRunState(runState) {
  if (typeof runState !== 'string') return false;
  return /running|in_progress|active|streaming|generating/i.test(runState);
}

function isIdleRunState(runState) {
  if (typeof runState !== 'string') return false;
  return /idle|done|completed|finished|stopped|success|failed|cancelled/i.test(runState);
}

function commitTaskProgressIfUnchanged(storeImpl, snapshotTask, progressPatch) {
  if (!storeImpl || typeof storeImpl.loadTasks !== 'function') return null;
  const tasks = storeImpl.loadTasks();
  const latest = Array.isArray(tasks) ? tasks.find((t) => t && t.id === snapshotTask.id) : null;
  if (!latest || latest.status !== 'running') {
    return null;
  }
  const snapRunVer = snapshotTask.runVersion ?? null;
  const latestRunVer = latest.runVersion ?? null;
  const snapUpdated = snapshotTask.updatedAt ?? null;
  const latestUpdated = latest.updatedAt ?? null;
  if (snapRunVer !== latestRunVer || snapUpdated !== latestUpdated) {
    return null;
  }

  const nextTask = {
    ...latest,
    status: progressPatch.status,
    ...(Array.isArray(progressPatch.secondarySessions) && progressPatch.secondarySessions.length
      ? { secondarySessions: progressPatch.secondarySessions }
      : {}),
  };

  if (typeof storeImpl.upsertTask === 'function') {
    const updated = storeImpl.upsertTask(nextTask);
    const missingExtra =
      (Array.isArray(nextTask.secondarySessions) && !Array.isArray(updated && updated.secondarySessions)) ||
      (latest.primarySession && !(updated && updated.primarySession)) ||
      (latest.runVersion !== undefined && (!updated || updated.runVersion !== latest.runVersion));
    if (missingExtra && typeof storeImpl.saveTasks === 'function') {
      try {
        const refreshed = storeImpl.loadTasks();
        const idx = refreshed.findIndex((t) => t && t.id === snapshotTask.id);
        if (idx >= 0) {
          refreshed[idx] = {
            ...refreshed[idx],
            status: progressPatch.status,
            ...(nextTask.secondarySessions ? { secondarySessions: nextTask.secondarySessions } : {}),
            ...(latest.primarySession ? { primarySession: latest.primarySession } : {}),
            ...(latest.runVersion !== undefined ? { runVersion: latest.runVersion } : {}),
            ...(latest.runStartedAt !== undefined ? { runStartedAt: latest.runStartedAt } : {}),
          };
          storeImpl.saveTasks(refreshed);
        }
      } catch {
        // ignore mock stores without saveTasks
      }
    }
    return updated || nextTask;
  }
  return nextTask;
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
    const cleanEmail = typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : null;
    const hasPid = Number.isInteger(daemonPid) && daemonPid > 0;
    const hasIdentityRequirement = Boolean(hasPid || cleanEmail);

    if (Array.isArray(activeList) && activeList.length > 0) {
      if (hasPid) {
        const byPid = activeList.find((d) => d && d.daemonPid === daemonPid);
        if (byPid) {
          if (!cleanEmail || !byPid.ok || !byPid.email || byPid.email === cleanEmail) {
            return byPid.conn || byPid;
          }
        }
      }
      if (cleanEmail) {
        const byEmail = activeList.find((d) => d && d.ok && d.email === cleanEmail);
        if (byEmail) return byEmail.conn || byEmail;
      }
      if (hasIdentityRequirement) {
        return null;
      }
      if (activeList.length === 1) {
        return activeList[0].conn || activeList[0];
      }
      return null;
    }

    if (cleanEmail && typeof lsImpl.findDaemonByEmail === 'function') {
      const found = await lsImpl.findDaemonByEmail(cleanEmail, { daemonDir, env }).catch(() => null);
      if (found) return found.conn || found;
    }

    if (hasIdentityRequirement) {
      return null;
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
      let res = null;
      if (conn) {
        res = await lsImpl.getRunState(conversationId, env, conn);
      } else if ((Number.isInteger(daemonPid) && daemonPid > 0) || (typeof email === 'string' && email.trim())) {
        // If caller gave explicit daemonPid or email and no verified daemon matched, refuse to guess!
        return null;
      } else {
        res = await lsImpl.getRunState(conversationId, env);
      }
      if (!res || !res.runState) return null;
      return {
        runState: String(res.runState),
        updateTime: res.updateTime || res.updatedAt || null,
        summary: res.summary || null,
        completedAfterDispatch: Boolean(res.completedAfterDispatch),
      };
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
      const needsDaemonLookup = runningTasks.some(
        (t) =>
          Boolean(daemonDir) ||
          Boolean(t.primarySession) ||
          (Array.isArray(t.secondarySessions) && t.secondarySessions.some((s) => s && s.conversationId))
      );
      if (needsDaemonLookup && typeof lsImpl.listActiveDaemonsWithIdentity === 'function') {
        activeList = await lsImpl.listActiveDaemonsWithIdentity({ daemonDir, env }).catch(() => null);
      }

      const updates = [];
      for (const task of runningTasks) {
        const stateKey = makeTrackedStateKey(task);
        purgeOtherTrackedKeysForTask(trackedState, task.id, stateKey);
        const prev = trackedState.get(stateKey) || {
          sawRunning: false,
          primaryState: null,
          lastSeq: 0,
          secondaryStates: {},
          updatedPostDispatchByKey: {},
        };

        const primaryMeta = task.primarySession && typeof task.primarySession === 'object' ? task.primarySession : null;
        const primaryConvId = task.conversationId || (primaryMeta && primaryMeta.conversationId) || null;
        const hasPrimarySlot = Boolean((primaryMeta && !primaryMeta.skipped) || primaryConvId);
        const primaryDispatched = Boolean(primaryConvId && (!primaryMeta || primaryMeta.pushed !== false));

        let expectedSessionCount = 0;
        let unpushedCount = 0;
        let resolvedTerminalCount = 0;
        let updatedTerminalCount = 0;
        let anyRunningNow = false;
        const nextUpdatedPostMap = { ...(prev.updatedPostDispatchByKey || {}) };

        let nextPrimaryState = prev.primaryState;
        if (hasPrimarySlot && !(primaryMeta && primaryMeta.skipped)) {
          expectedSessionCount += 1;
          if (!primaryDispatched) {
            unpushedCount += 1;
          } else {
            const stMeta = await pollConversationState(primaryConvId, {
              daemonPid: primaryMeta && Number.isInteger(primaryMeta.daemonPid) ? primaryMeta.daemonPid : null,
              email: primaryMeta && typeof primaryMeta.email === 'string' ? primaryMeta.email : null,
              activeList,
            });
            if (stMeta && stMeta.runState) {
              nextPrimaryState = stMeta.runState;
              if (isRunningRunState(stMeta.runState)) {
                anyRunningNow = true;
              } else if (isIdleRunState(stMeta.runState)) {
                resolvedTerminalCount += 1;
                if (didSessionUpdateAfterDispatch(stMeta, primaryMeta, task)) {
                  nextUpdatedPostMap.__primary = true;
                }
                if (nextUpdatedPostMap.__primary) updatedTerminalCount += 1;
              }
            }
          }
        }

        const nextSecondarySessions = Array.isArray(task.secondarySessions)
          ? task.secondarySessions.map((s) => ({ ...s }))
          : [];
        const nextSecondaryStates = { ...prev.secondaryStates };
        for (const sec of nextSecondarySessions) {
          if (!sec || sec.skipped === true) continue;
          const secKey = sec.nickId || sec.accountKey || sec.conversationId || `sec-${expectedSessionCount}`;
          expectedSessionCount += 1;
          if (sec.pushed === false || !sec.conversationId) {
            unpushedCount += 1;
            continue;
          }
          const stMeta = await pollConversationState(sec.conversationId, {
            daemonPid: Number.isInteger(sec.daemonPid) ? sec.daemonPid : null,
            email: typeof sec.email === 'string' ? sec.email : null,
            activeList,
          });
          if (stMeta && stMeta.runState) {
            sec.runState = stMeta.runState;
            nextSecondaryStates[secKey] = stMeta.runState;
            if (isRunningRunState(stMeta.runState)) {
              anyRunningNow = true;
            } else if (isIdleRunState(stMeta.runState)) {
              resolvedTerminalCount += 1;
              if (didSessionUpdateAfterDispatch(stMeta, sec, task)) {
                nextUpdatedPostMap[secKey] = true;
              }
              if (nextUpdatedPostMap[secKey]) updatedTerminalCount += 1;
            }
          }
        }

        const swarmProgress =
          primaryConvId && typeof swarmImpl.inspectSwarmProgress === 'function'
            ? swarmImpl.inspectSwarmProgress(brainRoot, primaryConvId, 0, {
                minTime: task.runStartedAt || null,
              })
            : { hasSwarm: false, lastSeq: 0, hasCoordinatorDone: false, activeMembers: 0 };

        const allExpectedTerminal =
          expectedSessionCount > 0 && unpushedCount === 0 && resolvedTerminalCount === expectedSessionCount;
        const allUpdatedPostDispatch =
          expectedSessionCount > 0 && unpushedCount === 0 && updatedTerminalCount === expectedSessionCount;
        const sawRunning = prev.sawRunning || anyRunningNow;
        const completed =
          allExpectedTerminal && (sawRunning || Boolean(swarmProgress.hasCoordinatorDone) || allUpdatedPostDispatch);

        // Verify task was NOT deleted, edited, or re-dispatched while async RPC calls were in flight (#3/#4)
        if (!isTaskSnapshotStillCurrent(storeImpl, task)) {
          trackedState.delete(stateKey);
          continue;
        }

        const changed =
          nextPrimaryState !== prev.primaryState ||
          swarmProgress.lastSeq !== prev.lastSeq ||
          JSON.stringify(nextSecondaryStates) !== JSON.stringify(prev.secondaryStates) ||
          completed;

        trackedState.set(stateKey, {
          sawRunning,
          primaryState: nextPrimaryState,
          lastSeq: swarmProgress.lastSeq || prev.lastSeq,
          secondaryStates: nextSecondaryStates,
          updatedPostDispatchByKey: nextUpdatedPostMap,
        });

        let finalStatus = task.status;
        if (completed) {
          const committed = commitTaskProgressIfUnchanged(storeImpl, task, {
            status: 'done',
            secondarySessions: nextSecondarySessions,
          });
          if (!committed) {
            trackedState.delete(stateKey);
            continue;
          }
          finalStatus = 'done';
          trackedState.delete(stateKey);
        }

        if (changed) {
          const eventPayload = {
            taskId: task.id,
            status: finalStatus,
            runVersion: task.runVersion ?? null,
            runState: nextPrimaryState,
            conversationId: primaryConvId,
            partial: unpushedCount > 0,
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
