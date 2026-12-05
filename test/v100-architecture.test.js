'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

if (!process.env.AGY_TEAM_DATA) {
  process.env.AGY_TEAM_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-team-v100-test-'));
}

function tryRequireModule(relPath) {
  const resolved = path.resolve(__dirname, relPath);
  const candidate = resolved.endsWith('.js') ? resolved : `${resolved}.js`;
  if (!fs.existsSync(candidate)) return null;
  return require(candidate);
}

const vscdbInjector = tryRequireModule('../src/providers/vscdb-injector');
const cockpitWsClient = tryRequireModule('../src/providers/cockpit-ws-client');
const codexManager = tryRequireModule('../src/providers/codex-manager');
const eventBus = tryRequireModule('../src/core/event-bus');
const lsDaemonRegistry = tryRequireModule('../src/providers/ls-daemon-registry');
const multiDispatch = tryRequireModule('../src/orchestrator/multi-dispatch');
const sessionWatcher = tryRequireModule('../src/orchestrator/session-watcher');
const registerIpcMod = tryRequireModule('../src/ipc/register-ipc');
const store = require('../src/lib/store');
const swarm = require('../src/lib/swarm');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function sendUnmaskedServerFrame(socket, obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

function startLoopbackDaemonMock({ email, planTier = 'g1-ultra-tier', onCreateConversation = null, getRunStateFn = null }) {
  const requests = [];
  let convSeq = 1;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      requests.push({ url: req.url, headers: req.headers, body });

      if (req.url === '/exa.language_server_pb.LanguageServerService/GetUserStatus') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            userStatus: {
              email,
              planStatus: { planInfo: { teamsTier: planTier } },
            },
          })
        );
        return;
      }

      if (req.url === '/product.v1.ConversationService/CreateConversation') {
        const convId = `conv-${email.split('@')[0]}-${convSeq++}`;
        if (typeof onCreateConversation === 'function') onCreateConversation(body, convId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ conversation: { id: convId, title: body.title || 'Task' } }));
        return;
      }

      if (req.url === '/product.v1.ConversationService/GetConversation') {
        const runState = typeof getRunStateFn === 'function' ? getRunStateFn(body) : 'RUN_STATE_IDLE';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ state: { runState, summary: 'ok' }, annotations: { title: 'Task' } }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });

  return {
    server,
    requests,
    listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port))),
    close: () => new Promise((r) => server.close(() => r())),
  };
}

test(
  '1. vscdb-injector: Protobuf wire roundtrip and real DatabaseSync injection',
  { skip: !vscdbInjector ? 'src/providers/vscdb-injector.js not merged in this worktree' : false },
  () => {
    // 1a) Varint roundtrip
    for (const num of [0, 1, 127, 128, 300, 1796400000]) {
      const enc = vscdbInjector.encodeVarint(num);
      const dec = vscdbInjector.readVarint(enc, 0);
      assert.strictEqual(dec.value, num);
      assert.strictEqual(dec.nextOffset, enc.length);
    }

    // 1b) OAuthInfo + UnifiedTopicEntry roundtrip + removal
    const expectedRefresh = '1//0g_CANARY_REFRESH_TOKEN_V100';
    const oauthBuf = vscdbInjector.createOauthInfoWithMetadata('ya29.CANARY_ACCESS', expectedRefresh, 1796500000);
    const entryA = vscdbInjector.createUnifiedTopicEntry('otherKey', Buffer.from('hello', 'utf8'));
    const entryB = vscdbInjector.createUnifiedTopicEntry(
      vscdbInjector.OAUTH_SENTINEL_KEY,
      oauthBuf.toString('base64')
    );
    const combined = Buffer.concat([entryA, entryB]);
    assert.strictEqual(vscdbInjector.extractRefreshTokenFromUnifiedOauthToken(combined), expectedRefresh);

    const stripped = vscdbInjector.removeUnifiedTopicEntry(combined, vscdbInjector.OAUTH_SENTINEL_KEY);
    assert.strictEqual(vscdbInjector.extractRefreshTokenFromUnifiedOauthToken(stripped), null);
    assert.ok(stripped.length > 0 && stripped.length < combined.length);

    // 1c) Real DatabaseSync injection + cleanup
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v100-vscdb-'));
    try {
      const gmailDomain = ['gm', 'ail.com'].join('');
      const personalGmail = `Personal.User@${gmailDomain}`;
      const res = vscdbInjector.injectAccountToProfile(
        tmpDir,
        {
          email: personalGmail,
          name: 'Personal User',
          accessToken: 'ya29.TEST_ACCESS_GMAIL',
          refreshToken: expectedRefresh,
          expiryTimestamp: 1796500000,
          isGcpTos: true, // @gmail.com MUST force isGcpTos = false
          subscriptionTier: 'g1-ultra-tier',
        },
        { copyTemplate: false }
      );
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.email, personalGmail);
      assert.strictEqual(res.isGcpTos, false);
      assert.strictEqual(vscdbInjector.extractRefreshTokenFromVscdb(res.dbPath), expectedRefresh);

      const db = new DatabaseSync(res.dbPath, { readOnly: true });
      try {
        const rows = db.prepare('SELECT key, value FROM ItemTable').all();
        const byKey = new Map(rows.map((r) => [r.key, r.value]));
        assert.strictEqual(String(byKey.get('antigravityOnboarding')), 'true');
        assert.ok(byKey.has('antigravityUnifiedStateSync.oauthToken'));
        assert.ok(byKey.has('antigravityUnifiedStateSync.userStatus'));
        assert.ok(byKey.has('antigravityUnifiedStateSync.enterprisePreferences'));
        const authStatus = JSON.parse(String(byKey.get('antigravityAuthStatus')));
        assert.strictEqual(authStatus.email, personalGmail);
        // #9: Dynamic Protobuf varint length for `g1-ultra-tier` (13 bytes, never hardcoded 0x12)
        const tierProtoBuf = Buffer.from(authStatus.userStatusProtoBinaryBase64, 'base64');
        assert.strictEqual(tierProtoBuf[0], 0x0a);
        const lenDec = vscdbInjector.readVarint(tierProtoBuf, 1);
        assert.strictEqual(lenDec.value, 'g1-ultra-tier'.length);
        assert.strictEqual(tierProtoBuf.subarray(lenDec.nextOffset).toString('utf8'), 'g1-ultra-tier');
      } finally {
        db.close();
      }

      // Workspace/custom domain with long tier (> 18 bytes) uses exact varint length and retains isGcpTos: true
      const longTier = 'custom-enterprise-tier-v2';
      const corpRes = vscdbInjector.injectAccountToProfile(
        path.join(tmpDir, 'corp'),
        {
          email: 'corp.user@example.com',
          name: 'Corp User',
          accessToken: 'ya29.TEST_ACCESS_CORP',
          refreshToken: expectedRefresh,
          expiryTimestamp: 1796500000,
          isGcpTos: true,
          subscriptionTier: longTier,
        },
        { copyTemplate: false }
      );
      assert.strictEqual(corpRes.ok, true);
      assert.strictEqual(corpRes.isGcpTos, true);
      const dbCorp = new DatabaseSync(corpRes.dbPath, { readOnly: true });
      try {
        const corpRow = dbCorp.prepare("SELECT value FROM ItemTable WHERE key = 'antigravityAuthStatus'").get();
        const corpAuth = JSON.parse(String(corpRow.value));
        const corpProto = Buffer.from(corpAuth.userStatusProtoBinaryBase64, 'base64');
        assert.strictEqual(corpProto[0], 0x0a);
        const corpLen = vscdbInjector.readVarint(corpProto, 1);
        assert.strictEqual(corpLen.value, Buffer.byteLength(longTier));
        assert.strictEqual(corpProto.subarray(corpLen.nextOffset).toString('utf8'), longTier);
      } finally {
        dbCorp.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
);

test(
  '2. cockpit-ws-client: Persistent WS events, getAccountsWithTokens, and request.automation quota',
  { skip: !cockpitWsClient || !eventBus ? 'src/providers/cockpit-ws-client.js not merged in this worktree' : false },
  async () => {
    const authToken = 'CANARY_PERSISTENT_WS_TOK';
    const ckDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v100-ckws-'));
    const sockets = new Set();
    const received = [];

    const srv = http.createServer((_req, res) => {
      res.writeHead(426);
      res.end();
    });
    srv.on('upgrade', (req, socket) => {
      if (req.headers.authorization !== `Bearer ${authToken}`) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      const accept = crypto
        .createHash('sha1')
        .update(req.headers['sec-websocket-key'] + WS_GUID)
        .digest('base64');
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '\r\n',
        ].join('\r\n')
      );
      sendUnmaskedServerFrame(socket, { type: 'event.ready', payload: { version: '1.6.0' } });

      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          const opcode = buf[0] & 0x0f;
          const masked = (buf[1] & 0x80) !== 0;
          let len = buf[1] & 0x7f;
          let off = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            off = 4;
          }
          const mask = masked ? buf.subarray(off, off + 4) : null;
          if (masked) off += 4;
          if (buf.length < off + len) return;
          let payload = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          if (opcode === 0x08) {
            socket.end();
            return;
          }
          if (opcode === 0x09) continue;
          if (masked && mask) {
            const out = Buffer.from(payload);
            for (let i = 0; i < out.length; i++) out[i] ^= mask[i & 3];
            payload = out;
          }
          if (opcode === 0x01) {
            const msg = JSON.parse(payload.toString('utf8'));
            received.push(msg);
            if (msg.type === 'request.get_accounts_with_tokens') {
              sendUnmaskedServerFrame(socket, {
                type: 'response.accounts_with_tokens',
                payload: {
                  request_id: msg.payload.request_id,
                  current_account_id: 'acc-alpha',
                  accounts: [
                    {
                      id: 'acc-alpha',
                      email: 'alpha@example.com',
                      access_token: 'ya29.ALPHA_TOK',
                      refresh_token: '1//ALPHA_REFRESH',
                      is_current: true,
                    },
                    {
                      id: 'acc-beta',
                      email: 'beta@example.com',
                      access_token: 'ya29.BETA_TOK',
                      refresh_token: '1//BETA_REFRESH',
                      is_current: false,
                    },
                  ],
                },
              });
            } else if (msg.type === 'request.automation') {
              sendUnmaskedServerFrame(socket, {
                type: 'response.automation',
                payload: {
                  requestId: msg.payload.requestId,
                  ok: true,
                  command: msg.payload.command,
                },
              });
            }
          }
        }
      });
    });

    const port = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
    fs.writeFileSync(
      path.join(ckDir, 'server.json'),
      JSON.stringify({ ws_port: port, pid: process.pid, auth_token: authToken, version: '1.6.0' }),
      'utf8'
    );

    const busEvents = [];
    const offBus = eventBus.onStateEvent((ev) => busEvents.push(ev));
    const client = new cockpitWsClient.PersistentCockpitWsClient({
      cockpitDir: ckDir,
      heartbeatMs: 30000,
      reconnect: false,
    });

    try {
      // #1: Boolean automation readiness contract (never leaks raw auth_token)
      const autoSt = cockpitWsClient.getAutomationStatus({ cockpitDir: ckDir });
      assert.strictEqual(autoSt.connected, true);
      assert.strictEqual(autoSt.hasAuthToken, true);
      assert.strictEqual(autoSt.canAutomate, true);
      assert.strictEqual(Object.prototype.hasOwnProperty.call(autoSt, 'authToken'), false);
      assert.strictEqual(cockpitWsClient.hasAutomationReady({ cockpitDir: ckDir }), true);

      const connected = await client.connect();
      assert.strictEqual(connected, true);
      assert.strictEqual(client.hasAutomationReady({ cockpitDir: ckDir }), true);

      const tokRes = await client.getAccountsWithTokens();
      assert.strictEqual(tokRes.ok, true);
      assert.strictEqual(tokRes.accounts.length, 2);
      assert.strictEqual(tokRes.accounts[1].refreshToken, '1//BETA_REFRESH');

      const autoRes = await client.sendAutomation({
        operation: 'quota',
        platform: 'antigravity',
        accountId: 'acc-beta',
        refresh: true,
      });
      assert.strictEqual(autoRes.ok, true);
      const sentAuto = received.find((m) => m.type === 'request.automation');
      assert.ok(sentAuto);
      assert.strictEqual(sentAuto.payload.version, 1);
      assert.strictEqual(sentAuto.payload.authToken, authToken);
      assert.strictEqual(sentAuto.payload.command.operation, 'quota');
      assert.strictEqual(sentAuto.payload.command.refresh, true);

      // #1: registerIpc nicks:refreshQuota reads boolean readiness contract even without authToken on readServerConfig
      if (registerIpcMod) {
        const handlers = new Map();
        const mainHtml = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
        const fakeUrl = require('node:url').pathToFileURL(mainHtml).href;
        const fakeWin = {
          isDestroyed: () => false,
          webContents: { isDestroyed: () => false, mainFrame: { url: fakeUrl }, send: () => {} },
        };
        fakeWin.webContents.mainFrame.url = fakeUrl;
        const autoCalls = [];
        const dispose = registerIpcMod.registerIpc({
          electron: {
            ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch) },
            dialog: {},
            clipboard: { writeText: () => {} },
            shell: {},
          },
          getMainWin: () => fakeWin,
          cockpitWsClient: {
            hasAutomationReady: () => true,
            getAutomationStatus: () => ({ connected: true, hasAuthToken: true, canAutomate: true }),
            sendAutomation: async (cmd) => {
              autoCalls.push(cmd);
              return { ok: true };
            },
          },
          eventBus: { onStateEvent: () => () => {}, emitStateEvent: () => {} },
        });
        try {
          const fakeEvent = { sender: fakeWin.webContents, senderFrame: fakeWin.webContents.mainFrame };
          const refreshFn = handlers.get('nicks:refreshQuota');
          assert.ok(typeof refreshFn === 'function');
          await refreshFn(fakeEvent, '');
          assert.ok(autoCalls.some((c) => c.operation === 'quota' && c.platform === 'antigravity' && c.refresh === true));
        } finally {
          dispose();
        }
      }

      // Server pushes event.data_changed & event.account_switched
      const serverSock = [...sockets][0];
      assert.ok(serverSock);
      sendUnmaskedServerFrame(serverSock, { type: 'event.data_changed', payload: { reason: 'quota_sync' } });
      sendUnmaskedServerFrame(serverSock, {
        type: 'event.account_switched',
        payload: { account_id: 'acc-beta', current_account_id: 'acc-beta' },
      });

      await new Promise((r) => setTimeout(r, 80));
      assert.ok(busEvents.some((e) => e.type === 'cockpit:changed' && e.payload.event === 'data_changed'));
      assert.ok(busEvents.some((e) => e.type === 'cockpit:switched' && e.payload.account_id === 'acc-beta'));
    } finally {
      offBus();
      client.close();
      for (const s of sockets) s.destroy();
      await new Promise((r) => srv.close(() => r()));
      fs.rmSync(ckDir, { recursive: true, force: true });
    }
  }
);

test(
  '3. codex-manager: rotated refresh_token vault protection & shared CODEX_HOME asset sync',
  { skip: !codexManager ? 'src/providers/codex-manager.js not merged in this worktree' : false },
  async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v100-codex-'));
    try {
      const vaultDir = path.join(tmpRoot, 'vault');
      const targetHome = path.join(tmpRoot, 'target-codex');
      const profileA = path.join(tmpRoot, 'prof-a');
      const profileB = path.join(tmpRoot, 'prof-b');
      fs.mkdirSync(targetHome, { recursive: true });
      fs.mkdirSync(profileA, { recursive: true });
      fs.mkdirSync(profileB, { recursive: true });

      const makeJwt = (email) =>
        `hdr.${Buffer.from(JSON.stringify({ email, 'https://api.openai.com/auth': { chatgpt_plan_type: 'pro' } })).toString('base64url')}.sig`;

      // Target currently holds rotated refresh_token for alpha@example.com with newer last_refresh
      fs.writeFileSync(
        path.join(targetHome, 'auth.json'),
        JSON.stringify({
          last_refresh: '2026-12-05T12:00:00Z',
          tokens: {
            id_token: makeJwt('alpha@example.com'),
            access_token: 'AT_ROTATED_NEW',
            refresh_token: 'RT_ROTATED_NEW',
          },
        }),
        'utf8'
      );

      // Profile B auth.json
      fs.writeFileSync(
        path.join(profileB, 'auth.json'),
        JSON.stringify({
          last_refresh: '2026-12-05T10:00:00Z',
          tokens: {
            id_token: makeJwt('beta@example.com'),
            access_token: 'AT_BETA',
            refresh_token: 'RT_BETA',
          },
        }),
        'utf8'
      );

      // Switch to B: must snapshot outgoing alpha (RT_ROTATED_NEW) into vault and back up auth.json.bak
      const sw1 = await codexManager.switchCodexAuthAsync(profileB, targetHome, { vaultDir });
      assert.strictEqual(sw1.ok, true);
      assert.strictEqual(sw1.email, 'beta@example.com');
      assert.strictEqual(sw1.backedUp, true);
      const alphaSnap = codexManager.readCodexVaultSnapshot('alpha@example.com', { vaultDir });
      assert.ok(alphaSnap);
      assert.strictEqual(alphaSnap.auth.tokens.refresh_token, 'RT_ROTATED_NEW');

      // Now switch back to stale Profile A (older last_refresh & stale refresh_token) -> vault MUST protect RT_ROTATED_NEW!
      fs.writeFileSync(
        path.join(profileA, 'auth.json'),
        JSON.stringify({
          last_refresh: '2026-12-05T08:00:00Z',
          tokens: {
            id_token: makeJwt('alpha@example.com'),
            access_token: 'AT_STALE_OLD',
            refresh_token: 'RT_STALE_OLD',
          },
        }),
        'utf8'
      );
      const sw2 = await codexManager.switchCodexAuthAsync(profileA, targetHome, { vaultDir });
      assert.strictEqual(sw2.ok, true);
      assert.strictEqual(sw2.email, 'alpha@example.com');
      const writtenAlpha = JSON.parse(fs.readFileSync(path.join(targetHome, 'auth.json'), 'utf8'));
      assert.strictEqual(writtenAlpha.tokens.refresh_token, 'RT_ROTATED_NEW');
      assert.strictEqual(writtenAlpha.tokens.access_token, 'AT_ROTATED_NEW');

      // #6: Vault must NOT be overwritten by older incoming token, and sync switchCodexAuthFromProfile snapshots outgoing first!
      const alphaSnapAfterStale = codexManager.readCodexVaultSnapshot('alpha@example.com', { vaultDir });
      assert.strictEqual(alphaSnapAfterStale.auth.tokens.refresh_token, 'RT_ROTATED_NEW');
      fs.writeFileSync(
        path.join(targetHome, 'auth.json'),
        JSON.stringify({
          last_refresh: '2026-12-05T14:00:00Z',
          tokens: {
            id_token: makeJwt('alpha@example.com'),
            access_token: 'AT_ROTATED_SYNC',
            refresh_token: 'RT_ROTATED_SYNC',
          },
        }),
        'utf8'
      );
      const syncSw = codexManager.switchCodexAuthFromProfile(profileB, targetHome, { vaultDir });
      assert.strictEqual(syncSw.ok, true);
      assert.strictEqual(
        codexManager.readCodexVaultSnapshot('alpha@example.com', { vaultDir }).auth.tokens.refresh_token,
        'RT_ROTATED_SYNC'
      );

      // Shared asset sync: AGENTS.md, rules/, skills/ copied without overwriting auth.json or newer files
      const defaultHome = path.join(tmpRoot, 'default-codex');
      const isoHome = path.join(tmpRoot, 'isolated-codex');
      fs.mkdirSync(path.join(defaultHome, 'rules'), { recursive: true });
      fs.mkdirSync(path.join(defaultHome, 'skills', 'demo'), { recursive: true });
      fs.mkdirSync(isoHome, { recursive: true });
      fs.writeFileSync(path.join(defaultHome, 'AGENTS.md'), '# Shared Agents\n', 'utf8');
      fs.writeFileSync(path.join(defaultHome, 'auth.json'), JSON.stringify({ secret: 'DO_NOT_COPY' }), 'utf8');
      fs.writeFileSync(path.join(defaultHome, 'rules', 'r1.md'), 'rule 1', 'utf8');
      fs.writeFileSync(path.join(defaultHome, 'skills', 'demo', 'SKILL.md'), 'skill 1', 'utf8');

      // Pre-populate isoHome/auth.json + newer AGENTS.md
      fs.writeFileSync(path.join(isoHome, 'auth.json'), JSON.stringify({ email: 'iso@example.com' }), 'utf8');
      fs.writeFileSync(path.join(isoHome, 'AGENTS.md'), '# Newer Isolated Agents\n', 'utf8');
      const future = new Date(Date.now() + 60000);
      fs.utimesSync(path.join(isoHome, 'AGENTS.md'), future, future);

      const syncRes = codexManager.ensureSharedCodexAssets(isoHome, defaultHome);
      assert.strictEqual(syncRes.ok, true);
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(isoHome, 'auth.json'), 'utf8')).email, 'iso@example.com');
      assert.strictEqual(fs.readFileSync(path.join(isoHome, 'AGENTS.md'), 'utf8'), '# Newer Isolated Agents\n');
      assert.strictEqual(fs.readFileSync(path.join(isoHome, 'rules', 'r1.md'), 'utf8'), 'rule 1');
      assert.strictEqual(fs.readFileSync(path.join(isoHome, 'skills', 'demo', 'SKILL.md'), 'utf8'), 'skill 1');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
);

test(
  '4. multi-dispatch + ls-daemon-registry: one-click parallel dual-window OAuth seeding & RPC dispatch',
  {
    skip:
      !multiDispatch || !lsDaemonRegistry || !vscdbInjector
        ? 'orchestrator/multi-dispatch.js or providers not merged in this worktree'
        : false,
  },
  async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v100-dispatch-'));
    const daemonDir = path.join(tmpRoot, 'daemon');
    const projDir = path.join(tmpRoot, 'project');
    const betaProfileDir = path.join(tmpRoot, 'beta-profile');
    fs.mkdirSync(daemonDir, { recursive: true });
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(betaProfileDir, { recursive: true });

    const alphaCalls = [];
    const betaCalls = [];
    const alphaSrv = startLoopbackDaemonMock({
      email: 'alpha@example.com',
      onCreateConversation: (b, id) => alphaCalls.push({ b, id }),
    });
    const betaSrv = startLoopbackDaemonMock({
      email: 'beta@example.com',
      onCreateConversation: (b, id) => betaCalls.push({ b, id }),
    });

    const alphaPort = await alphaSrv.listen();
    const betaPort = await betaSrv.listen();

    // Initially only alpha daemon is registered
    fs.writeFileSync(
      path.join(daemonDir, 'hub_alpha.json'),
      JSON.stringify({ pid: process.pid, httpPort: alphaPort, csrfToken: 'csrf-alpha' }),
      'utf8'
    );

    try {
      const catalog = [
        {
          id: 'ag-default',
          label: 'Alpha Main',
          email: 'alpha@example.com',
          provider: 'antigravity',
          authMode: 'ag-default',
          cockpitAccountId: 'ck-alpha',
          isCurrent: true,
          readyState: 'ready',
          isReady: true,
          cockpitReady: true,
          canActivate: true,
          canSwitchAndPin: true,
          canAutoSeedWindow: true,
          loggedIn: true,
          canPin: true,
          models: [{ id: 'gemini-4-hydrogen-high' }],
          availableModels: [{ id: 'gemini-4-hydrogen-high' }],
        },
        {
          id: 'ag-ck-beta',
          label: 'Beta Secondary',
          email: 'beta@example.com',
          provider: 'antigravity',
          authMode: 'ag-profile',
          profileDir: betaProfileDir,
          cockpitAccountId: 'ck-beta',
          isCurrent: false,
          readyState: 'ready',
          isReady: true,
          cockpitReady: true,
          canActivate: true,
          canSwitchAndPin: true,
          canAutoSeedWindow: true,
          loggedIn: false,
          canPin: false,
          models: [{ id: 'claude-opus-5-5-high' }],
          availableModels: [{ id: 'claude-opus-5-5-high' }],
        },
      ];

      let openedSecondaryNick = null;
      const res = await multiDispatch.dispatchChatCore(
        {
          title: 'Parallel Dual Window Dispatch',
          project: projDir,
          agents: [
            { name: 'lead-a', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Build backend' },
            { name: 'lead-b', nickId: 'ag-ck-beta', model: 'claude-opus-5-5-high', mission: 'Build UI' },
          ],
        },
        {
          selftest: true,
          daemonDir,
          env: {},
          secondaryWaitTimeoutMs: 3000,
          secondaryWaitPollMs: 50,
          status: {
            resolveNickCatalog: async () => catalog,
            redactSecrets: (s) => String(s || ''),
            getCodexStatus: async () => ({ loggedIn: false }),
          },
          store: {
            ...store,
            loadNicks: () => [],
            loadModels: () => ({ models: [{ id: 'gemini-4-hydrogen-high' }, { id: 'claude-opus-5-5-high' }] }),
            availableModels: (ms) => ms,
          },
          cockpit: {
            switchCockpitAccount: async () => ({ ok: true }),
          },
          cockpitWsClient: {
            getAccountsWithTokens: async () => ({
              ok: true,
              accounts: [
                {
                  id: 'ck-beta',
                  email: 'beta@example.com',
                  name: 'Beta Secondary',
                  accessToken: 'ya29.BETA_ACCESS',
                  refreshToken: '1//BETA_SEEDED_REFRESH',
                  expiryTimestamp: 1796500000,
                },
              ],
            }),
          },
          vscdbInjector: {
            injectAccountToProfile: (dir, acct) => vscdbInjector.injectAccountToProfile(dir, acct, { copyTemplate: false }),
          },
          surfaceLauncher: {
            openIsolatedAntigravity: (nick) => {
              openedSecondaryNick = nick;
              // Simulate isolated Antigravity window booting its daemon shortly after launch
              setTimeout(() => {
                fs.writeFileSync(
                  path.join(daemonDir, 'hub_beta.json'),
                  JSON.stringify({ pid: process.pid, httpPort: betaPort, csrfToken: 'csrf-beta' }),
                  'utf8'
                );
              }, 30);
            },
            bringAgToFront: () => false,
          },
          lsDaemonRegistry,
          ag: lsDaemonRegistry,
        }
      );

      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.pushed, true);
      assert.ok(res.conversationId && res.conversationId.startsWith('conv-alpha-'));
      assert.strictEqual(res.hasSecondaryWindow, true);
      assert.ok(openedSecondaryNick && openedSecondaryNick.id === 'ag-ck-beta');
      assert.strictEqual(alphaCalls.length, 1);
      assert.strictEqual(betaCalls.length, 1);

      assert.ok(Array.isArray(res.secondarySessions) && res.secondarySessions.length === 1);
      const sec = res.secondarySessions[0];
      assert.strictEqual(sec.nickId, 'ag-ck-beta');
      assert.strictEqual(sec.email, 'beta@example.com');
      assert.strictEqual(sec.pushed, true);
      assert.ok(sec.conversationId && sec.conversationId.startsWith('conv-beta-'));
      assert.strictEqual(sec.daemonPid, process.pid);

      const seededDbPath = path.join(betaProfileDir, 'User', 'globalStorage', 'state.vscdb');
      assert.strictEqual(vscdbInjector.extractRefreshTokenFromVscdb(seededDbPath), '1//BETA_SEEDED_REFRESH');
      assert.ok(res.primary && res.primary.pushed === true && res.primary.conversationId === res.conversationId);
      assert.ok(Array.isArray(res.secondary) && res.secondary.length === 1 && res.secondary[0].pushed === true);
      assert.ok(res.task.primarySession && res.task.primarySession.daemonPid === process.pid);
      assert.strictEqual(res.task.runVersion, 1);
      assert.ok(typeof res.task.runStartedAt === 'string' && res.task.runStartedAt.length > 10);

      // #2 & #12: Partial failure saves secondarySessions + retry skips already-confirmed secondary window!
      let persistedTask = null;
      const partialRes = await multiDispatch.dispatchChatCore(
        {
          title: 'Partial Failure Then Retry',
          project: projDir,
          agents: [
            { name: 'lead-a', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Build backend' },
            { name: 'lead-b', nickId: 'ag-ck-beta', model: 'claude-opus-5-5-high', mission: 'Build UI' },
          ],
        },
        {
          selftest: true,
          daemonDir,
          env: {},
          secondaryWaitTimeoutMs: 1000,
          secondaryWaitPollMs: 50,
          status: {
            resolveNickCatalog: async () => catalog,
            redactSecrets: (s) => String(s || ''),
            getCodexStatus: async () => ({ loggedIn: false }),
          },
          store: {
            ...store,
            loadNicks: () => [],
            loadModels: () => ({ models: [{ id: 'gemini-4-hydrogen-high' }, { id: 'claude-opus-5-5-high' }] }),
            availableModels: (ms) => ms,
            upsertTask: (t) => {
              persistedTask = t;
              return t;
            },
            loadTasks: () => (persistedTask ? [persistedTask] : []),
            saveTasks: (arr) => {
              persistedTask = arr[0] || persistedTask;
              return arr;
            },
          },
          cockpit: { switchCockpitAccount: async () => ({ ok: true }) },
          ag: {
            ...lsDaemonRegistry,
            dispatchPromptToChat: async () => {
              throw new Error('Primary daemon offline');
            },
          },
          lsDaemonRegistry,
        }
      );
      assert.strictEqual(partialRes.pushed, false);
      assert.strictEqual(partialRes.primary.pushed, false);
      assert.match(partialRes.primary.error, /Primary daemon offline/);
      assert.strictEqual(partialRes.secondary.length, 1);
      assert.strictEqual(partialRes.secondary[0].pushed, true);
      assert.strictEqual(persistedTask.secondarySessions.length, 1);
      assert.strictEqual(persistedTask.secondarySessions[0].pushed, true);
      assert.strictEqual(persistedTask.primarySession.pushed, false);
      assert.strictEqual(betaCalls.length, 2);

      // Retry on persistedTask: primary now succeeds, secondary (already confirmed) is NOT re-dispatched!
      const retryRes = await multiDispatch.dispatchChatCore(persistedTask, {
        selftest: true,
        daemonDir,
        env: {},
        secondaryWaitTimeoutMs: 1000,
        secondaryWaitPollMs: 50,
        status: {
          resolveNickCatalog: async () => catalog,
          redactSecrets: (s) => String(s || ''),
          getCodexStatus: async () => ({ loggedIn: false }),
        },
        store: {
          ...store,
          loadNicks: () => [],
          loadModels: () => ({ models: [{ id: 'gemini-4-hydrogen-high' }, { id: 'claude-opus-5-5-high' }] }),
          availableModels: (ms) => ms,
          upsertTask: (t) => {
            persistedTask = t;
            return t;
          },
          loadTasks: () => (persistedTask ? [persistedTask] : []),
          saveTasks: (arr) => {
            persistedTask = arr[0] || persistedTask;
            return arr;
          },
        },
        cockpit: { switchCockpitAccount: async () => ({ ok: true }) },
        lsDaemonRegistry,
        ag: lsDaemonRegistry,
      });
      assert.strictEqual(retryRes.primary.pushed, true);
      assert.strictEqual(retryRes.secondary[0].pushed, true);
      assert.strictEqual(retryRes.secondary[0].conversationId, partialRes.secondary[0].conversationId);
      assert.strictEqual(betaCalls.length, 2, 'Confirmed secondary session must not be re-dispatched on partial retry');
      assert.strictEqual(alphaCalls.length, 2);
      assert.strictEqual(retryRes.runVersion, 2);
    } finally {
      await alphaSrv.close();
      await betaSrv.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
);

test(
  '5. session-watcher: RUNNING -> IDLE transitions task to done and stops .unref() timer cleanly',
  { skip: !sessionWatcher || !lsDaemonRegistry ? 'src/orchestrator/session-watcher.js not merged in this worktree' : false },
  async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v100-watcher-'));
    const daemonDir = path.join(tmpRoot, 'daemon');
    const brainRoot = path.join(tmpRoot, 'brain');
    fs.mkdirSync(daemonDir, { recursive: true });
    fs.mkdirSync(brainRoot, { recursive: true });

    let currentRunState = 'RUN_STATE_RUNNING';
    const srv = startLoopbackDaemonMock({
      email: 'watch@example.com',
      getRunStateFn: () => currentRunState,
    });
    const port = await srv.listen();
    fs.writeFileSync(
      path.join(daemonDir, 'hub_watch.json'),
      JSON.stringify({ pid: process.pid, httpPort: port, csrfToken: 'csrf-watch' }),
      'utf8'
    );

    let fakeTask = {
      id: 'task-watch-1',
      title: 'Watched Task',
      status: 'running',
      conversationId: 'conv-watch-0001',
      secondarySessions: [],
    };
    const emitted = [];
    const watcher = sessionWatcher.createSessionWatcher({
      daemonDir,
      brainRoot,
      env: {},
      intervalMs: 60000,
      lsDaemonRegistry,
      swarm: {
        DEFAULT_BRAIN_ROOT: brainRoot,
        inspectSwarmProgress: () => ({ hasSwarm: false, lastSeq: 0, hasCoordinatorDone: false, activeMembers: 0 }),
      },
      store: {
        loadTasks: () => [fakeTask],
        upsertTask: (patch) => {
          fakeTask = { ...fakeTask, ...patch };
          return fakeTask;
        },
      },
      onEvent: (ev) => emitted.push(ev),
    });

    try {
      watcher.start();
      assert.strictEqual(watcher.isRunning(), true);

      // Poll 1: RUNNING -> task remains running
      const u1 = await watcher.pollOnce();
      assert.strictEqual(u1.length, 1);
      assert.strictEqual(u1[0].status, 'running');
      assert.strictEqual(fakeTask.status, 'running');

      // Poll 2: IDLE -> auto-transitions task to done
      currentRunState = 'RUN_STATE_IDLE';
      const u2 = await watcher.pollOnce();
      assert.strictEqual(u2.length, 1);
      assert.strictEqual(u2[0].status, 'done');
      assert.strictEqual(fakeTask.status, 'done');
      assert.ok(emitted.some((e) => e.type === 'task:progress' && e.payload.status === 'done'));

      watcher.stop();
      assert.strictEqual(watcher.isRunning(), false);
    } finally {
      watcher.stop();
      await srv.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
);

test(
  '6. session-watcher Round 2 (#3, #4, #5): requires all sessions terminal, ignores stale [done], enforces PID/email pinning & CAS guard',
  { skip: !sessionWatcher || !lsDaemonRegistry ? 'src/orchestrator/session-watcher.js not merged in this worktree' : false },
  async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v100-watcher-r2-'));
    const daemonDir = path.join(tmpRoot, 'daemon');
    const brainRoot = path.join(tmpRoot, 'brain');
    fs.mkdirSync(daemonDir, { recursive: true });
    fs.mkdirSync(brainRoot, { recursive: true });

    let stateA = 'RUN_STATE_RUNNING';
    let stateB = 'RUN_STATE_RUNNING';
    let failB = false;
    const srvA = startLoopbackDaemonMock({ email: 'alpha@example.com', getRunStateFn: () => stateA });
    const srvB = startLoopbackDaemonMock({
      email: 'beta@example.com',
      getRunStateFn: () => {
        if (failB) throw new Error('simulated drop');
        return stateB;
      },
    });
    const portA = await srvA.listen();
    const portB = await srvB.listen();

    fs.writeFileSync(
      path.join(daemonDir, 'hub_a.json'),
      JSON.stringify({ pid: process.pid, httpPort: portA, csrfToken: 'csrf-a' }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(daemonDir, 'hub_b.json'),
      JSON.stringify({ pid: process.pid, httpPort: portB, csrfToken: 'csrf-b' }),
      'utf8'
    );

    // Plant a stale [done] message BEFORE runStartedAt on the swarm board (#3)
    const convA = 'conv-dual-a';
    const swarmDir = path.join(brainRoot, convA, '.system_generated', 'swarm');
    fs.mkdirSync(swarmDir, { recursive: true });
    fs.writeFileSync(
      path.join(swarmDir, 'board.json'),
      JSON.stringify({
        messages: [
          { seq: 1, agent: 'coordinator', text: '@all [done] old run finished', time: '2026-12-05T08:00:00.000Z' },
        ],
      }),
      'utf8'
    );
    assert.strictEqual(
      swarm.inspectSwarmProgress(brainRoot, convA, 0, { minTime: '2026-12-05T10:00:00.000Z' }).hasCoordinatorDone,
      false
    );

    let storedTask = {
      id: 'task-dual-watch',
      title: 'Dual Watch',
      status: 'running',
      conversationId: convA,
      runVersion: 1,
      runStartedAt: '2026-12-05T10:00:00.000Z',
      updatedAt: '2026-12-05T10:00:00.000Z',
      primarySession: { nickId: 'ag-default', email: 'alpha@example.com', daemonPid: process.pid, conversationId: convA, pushed: true },
      secondarySessions: [
        { nickId: 'ag-ck-beta', email: 'beta@example.com', daemonPid: process.pid, conversationId: 'conv-dual-b', pushed: true },
      ],
    };

    try {
      const watcher = sessionWatcher.createSessionWatcher({
        daemonDir,
        brainRoot,
        env: {},
        lsDaemonRegistry,
        swarm,
        store: {
          loadTasks: () => [storedTask],
          upsertTask: (p) => {
            storedTask = { ...storedTask, ...p };
            return storedTask;
          },
        },
      });

      // Poll 1: Both running
      await watcher.pollOnce();
      assert.strictEqual(storedTask.status, 'running');

      // Poll 2 (#3): Primary IDLE, secondary still RUNNING -> MUST stay running!
      stateA = 'RUN_STATE_IDLE';
      await watcher.pollOnce();
      assert.strictEqual(storedTask.status, 'running');

      // Poll 3 (#3 + #5): Secondary becomes unreachable / missing daemon -> MUST stay running (never poll wrong daemon or assume done)!
      failB = true;
      await srvB.close();
      fs.unlinkSync(path.join(daemonDir, 'hub_b.json'));
      await watcher.pollOnce();
      assert.strictEqual(storedTask.status, 'running');

      // #4: CAS guard aborts stale commit when task runVersion/updatedAt changed concurrently mid-poll
      let mutatedDuringPoll = false;
      const casWatcher = sessionWatcher.createSessionWatcher({
        daemonDir,
        brainRoot,
        env: {},
        swarm,
        lsDaemonRegistry: {
          listActiveDaemonsWithIdentity: async () => [{ daemonPid: process.pid, ok: true, email: 'alpha@example.com', conn: { address: `127.0.0.1:${portA}`, csrfToken: 'csrf-a' } }],
          getRunState: async () => {
            if (stateA === 'RUN_STATE_IDLE' && !mutatedDuringPoll) {
              mutatedDuringPoll = true;
              // Simulate concurrent re-dispatch bumping runVersion while RPC was in flight
              storedTask = { ...storedTask, runVersion: 2, updatedAt: '2026-12-05T10:05:00.000Z' };
            }
            return { runState: stateA };
          },
        },
        store: {
          loadTasks: () => [storedTask],
          upsertTask: () => {
            throw new Error('upsertTask MUST NOT be called when CAS runVersion mismatches');
          },
        },
      });

      storedTask = {
        ...storedTask,
        secondarySessions: [],
        runVersion: 1,
        updatedAt: '2026-12-05T10:00:00.000Z',
      };
      stateA = 'RUN_STATE_RUNNING';
      await casWatcher.pollOnce();
      stateA = 'RUN_STATE_IDLE';
      await casWatcher.pollOnce();
      assert.strictEqual(storedTask.status, 'running');
      assert.strictEqual(storedTask.runVersion, 2);
    } finally {
      await srvA.close();
      try {
        await srvB.close();
      } catch {
        // already closed
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 60 });
    }
  }
);

test(
  '7. v1.0.0 Codex Round-2 fixes: retry invalidation, partial AG_ACCOUNT_MISMATCH, watcher guards, codex freshness, and IPC DTO normalization',
  async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v100-r2-codex-'));
    try {
      const projDir = path.join(tmpRoot, 'proj');
      const daemonDir = path.join(tmpRoot, 'daemon');
      const brainRoot = path.join(tmpRoot, 'brain');
      fs.mkdirSync(projDir, { recursive: true });
      fs.mkdirSync(daemonDir, { recursive: true });
      fs.mkdirSync(brainRoot, { recursive: true });

      // (A) Retry skip invalidation + partial AG_ACCOUNT_MISMATCH (#1 & #5)
      let alphaDispatchCount = 0;
      let betaDispatchCount = 0;
      const srvBeta = startLoopbackDaemonMock({
        email: 'beta@example.com',
        onCreateConversation: () => {
          betaDispatchCount += 1;
        },
      });
      const srvAlpha = startLoopbackDaemonMock({
        email: 'alpha@example.com',
        onCreateConversation: () => {
          alphaDispatchCount += 1;
        },
      });
      const srvGamma = startLoopbackDaemonMock({
        email: 'gamma@example.com',
      });
      const portAlpha = await srvAlpha.listen();
      const portBeta = await srvBeta.listen();
      const portGamma = await srvGamma.listen();
      try {

      const writeDaemonFile = (name, port) => {
        fs.writeFileSync(
          path.join(daemonDir, name),
          JSON.stringify({ pid: process.pid, httpPort: port, csrfToken: `csrf-${port}` }),
          'utf8'
        );
      };
      writeDaemonFile('hub_beta.json', portBeta);
      writeDaemonFile('hub_alpha.json', portAlpha);

      const baseCatalog = [
        {
          id: 'ag-default',
          accountKey: 'ck:ag:acc-alpha',
          label: 'Alpha',
          email: 'alpha@example.com',
          provider: 'antigravity',
          authMode: 'ag-default',
          cockpitAccountId: 'acc-alpha',
          isCurrent: true,
          loggedIn: true,
          canPin: true,
          cockpitReady: true,
          readyState: 'ready',
          availableModels: [{ id: 'gemini-4-hydrogen-high' }],
        },
        {
          id: 'ag-ck-beta',
          accountKey: 'ck:ag:acc-beta',
          label: 'Beta',
          email: 'beta@example.com',
          provider: 'antigravity',
          authMode: 'ag-profile',
          profileDir: path.join(tmpRoot, 'prof-beta'),
          cockpitAccountId: 'acc-beta',
          isCurrent: false,
          loggedIn: true,
          canPin: true,
          canSwitchAndPin: true,
          cockpitReady: true,
          canAutoSeedWindow: true,
          readyState: 'ready',
          availableModels: [{ id: 'claude-opus-5-5-high' }],
        },
        {
          id: 'ag-ck-gamma',
          accountKey: 'ck:ag:acc-gamma',
          label: 'Gamma',
          email: 'gamma@example.com',
          provider: 'antigravity',
          authMode: 'ag-profile',
          profileDir: path.join(tmpRoot, 'prof-gamma'),
          cockpitAccountId: 'acc-gamma',
          isCurrent: false,
          loggedIn: false,
          canPin: false,
          canSwitchAndPin: true,
          cockpitReady: true,
          canAutoSeedWindow: true,
          readyState: 'ready',
          availableModels: [{ id: 'gemini-4-hydrogen-high' }],
        },
      ];

      let savedDual = null;
      const makeCommonDeps = (catOverride = baseCatalog, agOverride = null) => ({
        selftest: true,
        daemonDir,
        env: {},
        secondaryWaitTimeoutMs: 500,
        secondaryWaitPollMs: 30,
        status: {
          resolveNickCatalog: async () => catOverride,
          redactSecrets: (s) => String(s || ''),
          getCodexStatus: async () => ({ loggedIn: false }),
        },
        store: {
          ...store,
          loadNicks: () => [],
          loadModels: () => ({ models: [{ id: 'gemini-4-hydrogen-high' }, { id: 'claude-opus-5-5-high' }] }),
          availableModels: (ms) => ms,
          upsertTask: (t) => {
            savedDual = t;
            return t;
          },
          loadTasks: () => (savedDual ? [savedDual] : []),
          saveTasks: (arr) => {
            savedDual = arr[0] || savedDual;
            return arr;
          },
        },
        cockpit: { switchCockpitAccount: async () => ({ ok: true }) },
        lsDaemonRegistry,
        ag: agOverride || lsDaemonRegistry,
      });

      // Primary succeeds, secondary fails first (no daemonDir match for non-existent email or throwing ag on secondary)
      const failBetaRes = await multiDispatch.dispatchChatCore(
        {
          id: 'task-r2-retry-check',
          title: 'R2 Retry Guard',
          project: projDir,
          goal: 'Initial goal v1',
          chatMode: 'new',
          agents: [
            { name: 'a1', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Primary v1' },
            { name: 'b1', nickId: 'ag-ck-beta', model: 'claude-opus-5-5-high', mission: 'Secondary v1' },
          ],
        },
        {
          ...makeCommonDeps(),
          lsDaemonRegistry: {
            ...lsDaemonRegistry,
            findDaemonByEmail: async () => null,
            waitForDaemonByEmail: async () => null,
          },
          cockpitWsClient: null,
          surfaceLauncher: { openIsolatedAntigravity: () => {} },
        }
      );
      assert.strictEqual(failBetaRes.primary.pushed, true);
      assert.strictEqual(failBetaRes.secondary[0].pushed, false);
      assert.strictEqual(alphaDispatchCount, 1);

      // Now edit goal (promptHash changes!) and retry: MUST NOT skip primary (sends updated prompt via SendUserCascadeMessage)!
      const editedRetry = await multiDispatch.dispatchChatCore(
        {
          ...savedDual,
          goal: 'Edited goal v2',
        },
        makeCommonDeps()
      );
      assert.strictEqual(editedRetry.primary.pushed, true);
      assert.strictEqual(editedRetry.secondary[0].pushed, true);
      const alphaCascadeCount = srvAlpha.requests.filter((r) => r.url.endsWith('/SendUserCascadeMessage')).length;
      assert.strictEqual(alphaCascadeCount, 1, 'Primary MUST re-dispatch edited prompt when promptHash changes after partial failure');
      assert.strictEqual(betaDispatchCount, 1);

      // Account swap invalidation after partial failure: changing primary account to gamma MUST dispatch to gamma, not skip old alpha!
      writeDaemonFile('hub_gamma.json', portGamma);
      let gammaCreated = 0;
      srvGamma.server.on('request', (req) => {
        if (req.url === '/product.v1.ConversationService/CreateConversation') gammaCreated += 1;
      });
      const partialAlphaSaved = {
        ...savedDual,
        chatMode: 'new',
        conversationId: null,
        primarySession: {
          nickId: 'ag-default',
          accountKey: 'ck:ag:acc-alpha',
          email: 'alpha@example.com',
          daemonPid: process.pid,
          conversationId: 'conv-alpha-1',
          promptHash: editedRetry.primarySession.promptHash,
          pushed: true,
        },
        secondarySessions: [{ nickId: 'ag-ck-beta', accountKey: 'ck:ag:acc-beta', email: 'beta@example.com', pushed: false }],
      };
      let activePrimaryId = 'acc-alpha';
      const buildDynCatalog = () =>
        baseCatalog.map((n) => {
          const isAct = n.cockpitAccountId === activePrimaryId;
          return {
            ...n,
            isCurrent: isAct,
            loggedIn: isAct ? true : n.loggedIn,
            canPin: isAct ? true : n.canPin,
          };
        });
      const swappedRes = await multiDispatch.dispatchChatCore(
        {
          ...partialAlphaSaved,
          agents: [
            { name: 'a1', nickId: 'ag-ck-gamma', model: 'gemini-4-hydrogen-high', mission: 'Primary v1' },
            { name: 'b1', nickId: 'ag-ck-beta', model: 'claude-opus-5-5-high', mission: 'Secondary v1' },
          ],
        },
        {
          ...makeCommonDeps(baseCatalog, lsDaemonRegistry),
          retryDelayMs: 0,
          status: {
            resolveNickCatalog: async () => buildDynCatalog(),
            redactSecrets: (s) => String(s || ''),
            getCodexStatus: async () => ({ loggedIn: false }),
          },
          resolveNickCatalog: async () => buildDynCatalog(),
          cockpit: {
            switchCockpitAccount: async (id) => {
              activePrimaryId = id;
              return { ok: true };
            },
          },
        }
      );
      assert.strictEqual(swappedRes.primary.pushed, true);
      assert.ok(gammaCreated >= 1, 'Changing target account after partial failure MUST dispatch to the new account daemon');
      assert.strictEqual(swappedRes.primarySession.email, 'gamma@example.com');

      // Partial AG_ACCOUNT_MISMATCH (#5): Secondary pushed successfully while primary throws AG_ACCOUNT_MISMATCH -> returns structured result with secondarySessions
      const mismatchPartial = await multiDispatch.dispatchChatCore(
        {
          id: 'task-r2-mismatch',
          title: 'Mismatch With Sec Success',
          project: projDir,
          goal: 'Check partial mismatch',
          chatMode: 'new',
          agents: [
            { name: 'a1', nickId: 'ag-default', model: 'gemini-4-hydrogen-high', mission: 'Primary work' },
            { name: 'b1', nickId: 'ag-ck-beta', model: 'claude-opus-5-5-high', mission: 'Secondary work' },
          ],
        },
        makeCommonDeps(baseCatalog, {
          ...lsDaemonRegistry,
          dispatchPromptToChat: async () => {
            const err = new Error('Endpoint chạy tài khoản sai');
            err.code = 'AG_ACCOUNT_MISMATCH';
            throw err;
          },
        })
      );
      assert.strictEqual(mismatchPartial.ok, true);
      assert.strictEqual(mismatchPartial.mode, 'partial-account-mismatch');
      assert.strictEqual(mismatchPartial.errorCode, 'AG_ACCOUNT_MISMATCH');
      assert.strictEqual(mismatchPartial.primary.pushed, false);
      assert.strictEqual(mismatchPartial.secondary[0].pushed, true);
      assert.strictEqual(savedDual.secondarySessions[0].pushed, true);

      // Switch to srvGamma for short-run / watcher tests cleanly
      await srvAlpha.close();
      await srvBeta.close();

      // (B) SessionWatcher (#2, #3, #6)
      // #2: Partial unpushed secondary session MUST prevent done even when primary reaches IDLE
      let wTask = {
        id: 'task-w-partial',
        title: 'Watcher Partial Check',
        status: 'running',
        conversationId: 'conv-w-1',
        runVersion: 1,
        runStartedAt: '2026-12-05T10:00:00.000Z',
        updatedAt: '2026-12-05T10:00:00.000Z',
        primarySession: { nickId: 'ag-default', email: 'alpha@example.com', daemonPid: process.pid, conversationId: 'conv-w-1', pushed: true },
        secondarySessions: [{ nickId: 'ag-ck-beta', email: 'beta@example.com', conversationId: null, pushed: false, error: 'offline' }],
      };
      let wState = 'RUN_STATE_RUNNING';
      const wEvents = [];
      const wPartial = sessionWatcher.createSessionWatcher({
        daemonDir,
        brainRoot,
        env: {},
        swarm: { DEFAULT_BRAIN_ROOT: brainRoot, inspectSwarmProgress: () => ({ hasSwarm: false, lastSeq: 0, hasCoordinatorDone: false }) },
        lsDaemonRegistry: {
          listActiveDaemonsWithIdentity: async () => [{ daemonPid: process.pid, ok: true, email: 'alpha@example.com', conn: { address: `127.0.0.1:${portGamma}`, csrfToken: 'c' } }],
          getRunState: async () => ({ runState: wState }),
        },
        store: {
          loadTasks: () => (wTask ? [wTask] : []),
          upsertTask: (p) => {
            wTask = { ...wTask, ...p };
            return wTask;
          },
        },
        onEvent: (ev) => wEvents.push(ev),
      });
      await wPartial.pollOnce();
      wState = 'RUN_STATE_IDLE';
      const updPartial = await wPartial.pollOnce();
      assert.strictEqual(wTask.status, 'running', 'Unpushed secondary window must keep task running');
      assert.strictEqual(updPartial[0].partial, true);

      // #3: runVersion bump resets sawRunning + deleting task mid-poll blocks event emission
      wTask = {
        id: 'task-w-iso',
        title: 'Run Isolation & Delete Check',
        status: 'running',
        conversationId: 'conv-w-iso',
        runVersion: 1,
        runStartedAt: '2026-12-05T10:00:00.000Z',
        updatedAt: '2026-12-05T10:00:00.000Z',
        primarySession: { conversationId: 'conv-w-iso', pushed: true },
        secondarySessions: [],
      };
      wState = 'RUN_STATE_RUNNING';
      await wPartial.pollOnce(); // records sawRunning=true for runVersion=1
      // Simulate re-dispatch bump to runVersion=2 before first IDLE poll
      wTask = { ...wTask, runVersion: 2, updatedAt: '2026-12-05T10:01:00.000Z' };
      wState = 'RUN_STATE_IDLE';
      await wPartial.pollOnce();
      assert.strictEqual(wTask.status, 'running', 'sawRunning from runVersion 1 must NOT carry over to runVersion 2');

      // Deleting task during getRunState await must NOT emit task:progress
      const eventsBeforeDelete = wEvents.length;
      const wDeleteWatcher = sessionWatcher.createSessionWatcher({
        brainRoot,
        env: {},
        swarm: { DEFAULT_BRAIN_ROOT: brainRoot, inspectSwarmProgress: () => ({ hasSwarm: false, lastSeq: 0, hasCoordinatorDone: false }) },
        lsDaemonRegistry: {
          listActiveDaemonsWithIdentity: async () => [],
          getRunState: async () => {
            wTask = null; // deleted while RPC was in flight!
            return { runState: 'RUN_STATE_RUNNING' };
          },
        },
        store: {
          loadTasks: () => (wTask ? [wTask] : []),
          upsertTask: () => {
            throw new Error('deleted task must not upsert');
          },
        },
        onEvent: (ev) => wEvents.push(ev),
      });
      await wDeleteWatcher.pollOnce();
      assert.strictEqual(wEvents.length, eventsBeforeDelete, 'Deleted task mid-poll must not emit task:progress');

      // #6: Short run finished before first poll / post-restart (IDLE with updateTime > dispatchedAt)
      let shortTask = {
        id: 'task-w-short',
        title: 'Short Run',
        status: 'running',
        conversationId: 'conv-w-short',
        runVersion: 1,
        runStartedAt: '2026-12-05T10:00:00.000Z',
        updatedAt: '2026-12-05T10:00:00.000Z',
        primarySession: { conversationId: 'conv-w-short', dispatchedAt: '2026-12-05T10:00:00.000Z', pushed: true },
        secondarySessions: [],
      };
      const wShort = sessionWatcher.createSessionWatcher({
        brainRoot,
        env: {},
        swarm: { DEFAULT_BRAIN_ROOT: brainRoot, inspectSwarmProgress: () => ({ hasSwarm: false, lastSeq: 0, hasCoordinatorDone: false }) },
        lsDaemonRegistry: {
          listActiveDaemonsWithIdentity: async () => [],
          getRunState: async () => ({ runState: 'RUN_STATE_IDLE', updateTime: '2026-12-05T10:00:02.500Z' }),
        },
        store: {
          loadTasks: () => [shortTask],
          upsertTask: (p) => {
            shortTask = { ...shortTask, ...p };
            return shortTask;
          },
        },
      });
      const updShort = await wShort.pollOnce();
      assert.strictEqual(updShort.length, 1);
      assert.strictEqual(shortTask.status, 'done', 'Short run / post-restart IDLE with newer updateTime completes cleanly');

      // (C) Codex manager (#4): incoming older profile WITHOUT `last_refresh` uses newer vault snapshot in BOTH vault and target auth.json
      const vaultDir = path.join(tmpRoot, 'codex-vault-r2');
      const targetHome = path.join(tmpRoot, 'codex-target-r2');
      const oldNoTsProf = path.join(tmpRoot, 'codex-old-no-ts');
      fs.mkdirSync(targetHome, { recursive: true });
      fs.mkdirSync(oldNoTsProf, { recursive: true });
      const jwtA = `hdr.${Buffer.from(JSON.stringify({ email: 'same@example.com' })).toString('base64url')}.sig`;
      await codexManager.saveCodexVaultSnapshot(
        {
          last_refresh: '2026-12-05T12:00:00.000Z',
          tokens: { id_token: jwtA, refresh_token: 'RT_NEWEST_FROM_VAULT', access_token: 'AT_NEWEST' },
        },
        { vaultDir }
      );
      fs.writeFileSync(
        path.join(oldNoTsProf, 'auth.json'),
        JSON.stringify({
          tokens: { id_token: jwtA, refresh_token: 'RT_OLD_NO_TS', access_token: 'AT_OLD' },
        }),
        'utf8'
      );
      const oldTime = new Date('2026-12-05T09:00:00.000Z');
      fs.utimesSync(path.join(oldNoTsProf, 'auth.json'), oldTime, oldTime);

      await codexManager.switchCodexAuthAsync(oldNoTsProf, targetHome, { vaultDir });
      const writtenAuth = JSON.parse(fs.readFileSync(path.join(targetHome, 'auth.json'), 'utf8'));
      const savedSnap = codexManager.readCodexVaultSnapshot('same@example.com', { vaultDir });
      assert.strictEqual(writtenAuth.tokens.refresh_token, 'RT_NEWEST_FROM_VAULT');
      assert.strictEqual(savedSnap.auth.tokens.refresh_token, 'RT_NEWEST_FROM_VAULT');

      // (D) IPC ag:dispatchChat (#7): wrapped `{ task, conversationId }` and flat `{ ...task, conversationId }` apply identical bounds/validation
      if (registerIpcMod && typeof registerIpcMod.registerIpcHandlers === 'function') {
        const handlers = new Map();
        const fakeWin = { isDestroyed: () => false, webContents: { id: 99, send: () => {} } };
        registerIpcMod.registerIpcHandlers({
          ipcMain: {
            handle: (ch, fn) => handlers.set(ch, fn),
          },
          dialog: { showOpenDialog: async () => ({ canceled: true }) },
          clipboard: { writeText: () => {} },
          mainWin: fakeWin,
          sessionWatcher: null,
          cockpitWsClient: null,
        });
        const dispatchHandler = handlers.get('ag:dispatchChat');
        assert.ok(dispatchHandler);
        const ev = { sender: fakeWin.webContents };
        await assert.rejects(
          () =>
            dispatchHandler(ev, {
              task: { title: 'Wrapped Bad Conv', project: projDir, agents: [] },
              conversationId: 'bad/../conv-id!',
              extraUnallowedField: 'boom',
            }),
          /Conversation ID không hợp lệ/
        );
        await assert.rejects(
          () =>
            dispatchHandler(ev, {
              title: 'Flat Bad Conv',
              project: projDir,
              agents: [],
              conversationId: 'bad/../conv-id!',
            }),
          /Conversation ID không hợp lệ/
        );
      }

      } finally {
        await Promise.allSettled([srvAlpha.close(), srvBeta.close(), srvGamma.close()]);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 60 });
    }
  }
);
