'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { collectLiveAgents, redact, resolveSafeBrainPath } = require('../src/overlay/agent-feed');

test('overlay agent-feed redacts secrets and personal home paths, blocks traversal, and summarizes swarm agents', () => {
  const fakePat = 'gh' + 'p_' + 'A'.repeat(28);
  const fakeKey = 's' + 'k-proj-' + 'B'.repeat(26);
  const sampleWinPath = ['C:', 'Users', 'alice_dev', 'project', 'src', 'app.js'].join('\\');
  const scrubbed = redact(`Path=${sampleWinPath} token=${fakePat} Bearer ${fakeKey}`);
  assert.ok(!scrubbed.includes(fakePat));
  assert.ok(!scrubbed.includes(fakeKey));
  assert.ok(!scrubbed.includes('alice_dev'));

  const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-overlay-brain-'));
  assert.strictEqual(resolveSafeBrainPath(tmpBrain, '../escape', 'swarm.json'), null);
  assert.strictEqual(resolveSafeBrainPath(tmpBrain, 'bad/id', 'swarm.json'), null);

  const coordConv = 'coord-11112222-3333';
  const workerConv = 'worker-44445555-6666';
  const swarmDir = path.join(tmpBrain, coordConv, '.system_generated', 'swarm');
  const coordLogDir = path.join(tmpBrain, coordConv, '.system_generated', 'logs');
  const workerLogDir = path.join(tmpBrain, workerConv, '.system_generated', 'logs');
  fs.mkdirSync(swarmDir, { recursive: true });
  fs.mkdirSync(coordLogDir, { recursive: true });
  fs.mkdirSync(workerLogDir, { recursive: true });

  fs.writeFileSync(
    path.join(swarmDir, 'members.json'),
    JSON.stringify({
      title: 'Overlay Test Swarm',
      members: {
        coordinator: { role: 'coordinator', model: 'gemini-4-hydrogen-high', phase: 'RUNNING', wake_mode: 'working' },
        'ui-worker': {
          role: 'worker',
          conversation_id: workerConv,
          applied_model: 'gemini-4-carbon-high',
          phase: 'RUNNING',
          wake_mode: 'working',
        },
      },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(swarmDir, 'board.jsonl'),
    JSON.stringify({ seq: 1, agent: 'ui-worker', text: `Working with ${fakeKey}` }) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(workerLogDir, 'transcript.jsonl'),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 5,
      model: 'gemini-4-carbon-high',
      thought: `Editing file at ${sampleWinPath}`,
      tool_calls: [{ name: 'edit_file', args: { Path: sampleWinPath } }],
    }) + '\n',
    'utf8'
  );

  const snap = collectLiveAgents({ brainRoot: tmpBrain });
  assert.strictEqual(snap.swarmTitle, 'Overlay Test Swarm');
  assert.strictEqual(snap.agents.length, 2);
  const worker = snap.agents.find((a) => a.handle === '@ui-worker');
  assert.ok(worker);
  assert.strictEqual(worker.working, true);
  assert.strictEqual(worker.badge, 'ĐANG SỬA CODE');
  assert.strictEqual(worker.targetFile, 'app.js');
  assert.match(worker.headline, /Đang sửa app\.js/);
  assert.ok(!worker.detail.includes('alice_dev'));
  assert.ok(!worker.detail.includes(fakeKey));
});
