import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { monitorGateway } from '../src/gateway-recovery.mjs';

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const mcp = fileURLToPath(new URL('../src/mcp-status.mjs', import.meta.url));
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const write = (path, value) => writeFile(path, JSON.stringify(value), { mode: 0o600 });

async function until(check, reason) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(40);
  }
  assert.fail(reason);
}

async function contact(record, action = 'health') {
  if (!record || !/^http:\/\/127\.0\.0\.1:\d+$/.test(record.origin)) return false;
  try {
    const res = await fetch(record.origin + '/_workbuddy/' + action, {
      method: action === 'stop' ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + record.key, connection: 'close' },
      signal: AbortSignal.timeout(500), redirect: 'error',
    });
    await res.body?.cancel();
    return res.status === 204;
  } catch { return false; }
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function fixture(t, { occupied = false, empty = false, invalid } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'zenmux-recovery-'));
  const state = join(home, 'state');
  await mkdir(state);
  const requests = [];
  const upstream = createServer((req, res) => {
    requests.push(req.url);
    req.resume();
    res.writeHead(req.url === '/oauth/revoke' ? 200 : 503).end('{}');
  });
  const issuer = await listen(upstream);
  const reservedKeys = [];
  const reserved = createServer((req, res) => {
    if (req.headers.authorization || req.headers['x-api-key']) reservedKeys.push(req.url);
    res.writeHead(404).end();
  });
  const origin = await listen(reserved);
  const apiBase = issuer + '/api/v1';
  const key = randomBytes(32).toString('base64url');
  const env = {
    HOME: home, USERPROFILE: home, TMPDIR: home, TEMP: home, TMP: home,
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    HTTP_PROXY: issuer, HTTPS_PROXY: issuer, NO_PROXY: '127.0.0.1,localhost',
    ZENMUX_WORKBUDDY_HOME: state,
    ZENMUX_WORKBUDDY_MODELS_PATH: join(home, 'models.json'),
    ZENMUX_WORKBUDDY_IMAGE_DIR: join(home, 'images'),
    ZENMUX_WORKBUDDY_OAUTH_ORIGIN: issuer,
    ZENMUX_WORKBUDDY_OAUTH_BROWSER_ORIGIN: issuer,
    ZENMUX_WORKBUDDY_CLIENT_ID: 'recovery-test',
    ZENMUX_WORKBUDDY_PROTOCOL_CATALOG_URL: issuer + '/protocols',
    ZENMUX_API_BASE_URL: apiBase,
  };
  const gatewayFile = join(state, 'gateway.json');
  const credentialsFile = join(state, 'credentials.json');
  const selectionFile = join(state, 'models-selection.json');
  const original = { origin, key, apiBase: invalid === 'apiBase' ? issuer + '/other' : apiBase };
  const managed = {
    id: 'zenmux-oauth/openai/test', vendor: 'zenmux-workbuddy-oauth', api: 'openai-responses',
    url: origin + '/v1/responses', apiKey: key, name: 'Custom label', supportsToolCall: true,
  };
  const manual = { id: 'openai/test', vendor: 'custom', apiKey: 'user-value', url: issuer + '/custom' };
  const models = empty ? [manual] : [manual, managed];
  const originalModels = { models, availableModels: models.map(m => m.id), extra: { keep: true } };
  const gateway = () => read(gatewayFile);
  const children = [];
  t.after(async () => {
    for (const { child, exited } of children) {
      child.stdin.end();
      const timeout = setTimeout(() => child.kill('SIGKILL'), 2500);
      try { await exited; } finally { clearTimeout(timeout); }
    }
    const current = await gateway().catch(() => null);
    if (current?.pid && await contact(current, 'stop')) {
      await until(async () => !await contact(current), 'test gateway did not stop');
    }
    await Promise.all([upstream, reserved].filter(s => s.listening).map(s => new Promise(resolve => {
      s.close(resolve);
      s.closeAllConnections();
    })));
    await rm(home, { recursive: true, force: true });
    for (const { child } of children) assert.equal(child.exitCode, 0, 'MCP must exit when stdin closes');
  });
  if (invalid !== 'missing') await write(credentialsFile, {
    origin: issuer, client_id: invalid === 'client' ? 'different-client' : env.ZENMUX_WORKBUDDY_CLIENT_ID,
    access_token: 'test-access', refresh_token: 'test-refresh', expires_at: Date.now() + 3600000,
    ...(invalid === 'refresh' && { refresh_state: { reason: 'refresh_rejected', startedAt: Date.now() } }),
  });
  await write(gatewayFile, original);
  await write(env.ZENMUX_WORKBUDDY_MODELS_PATH, originalModels);
  await write(selectionFile, { ids: empty ? [] : ['openai/test'] });
  if (!occupied) await new Promise(resolve => reserved.close(resolve));

  const run = command => execute(process.execPath, [cli, command], { env, timeout: 8000 });
  async function initialize() {
    const child = spawn(process.execPath, [mcp], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    children.push({ child, exited: once(child, 'close') });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let id = 0;
    async function rpc(method, params) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
      const message = JSON.parse((await lines.next()).value);
      assert.equal(message.id, id);
      assert.ok(message.result);
      return message.result;
    }
    await rpc('initialize', { protocolVersion: '2025-03-26' });
    return async () => (await rpc('tools/call', { name: 'zenmux_connection_status' })).content[0].text;
  }
  return {
    initialize, run, env, gateway, original, requests, reservedKeys, originalModels, selectionFile, credentialsFile,
    models: () => read(env.ZENMUX_WORKBUDDY_MODELS_PATH),
  };
}

test('status restores an offline gateway after graceful termination or a crash without refreshing models', async t => {
  const f = await fixture(t);
  for (const signal of ['SIGTERM', 'SIGKILL', null]) {
    assert.match((await f.run('status')).stdout, /^ZenMux connected/);
    const current = await f.gateway();
    assert.equal(current.origin, f.original.origin);
    assert.equal(current.key, f.original.key);
    assert.ok(await contact(current));
    assert.deepEqual(await f.models(), f.originalModels);
    assert.deepEqual(f.requests, []);
    if (signal) {
      assert.ok(Number.isSafeInteger(current.pid) && current.pid > 1 && current.pid !== process.pid);
      process.kill(current.pid, signal);
      await until(async () => !await contact(current), 'gateway did not stop after ' + signal);
      assert.equal((await f.gateway()).key, f.original.key);
    }
  }
});

test('MCP initialize alone restores a stopped gateway and logout prevents later recovery', { timeout: 20000 }, async t => {
  const f = await fixture(t);
  const status = await f.initialize();
  await until(() => contact(f.original), 'MCP initialization did not bring back the gateway');
  assert.match(await status(), /^ZenMux connected/);
  assert.deepEqual(f.requests, []);
  await f.run('logout');
  await until(async () => !await contact(f.original), 'logout did not stop the gateway');
  await assert.rejects(read(f.credentialsFile), { code: 'ENOENT' });
  await assert.rejects(f.gateway(), { code: 'ENOENT' });
  assert.match(await status(), /^ZenMux disconnected/);
  await assert.rejects(f.run('status'), { code: 1 });
  assert.equal(await contact(f.original), false);
  assert.deepEqual((await f.models()).models, [f.originalModels.models[0]]);
  assert.deepEqual(f.requests, ['/oauth/revoke']);
});

test('login restores a gateway from a refreshable grant without browser authorization or a token exchange', async t => {
  const f = await fixture(t);
  const credentials = { ...await read(f.credentialsFile), expires_at: Date.now() - 60000 };
  await write(f.credentialsFile, credentials);
  const result = await f.run('login');
  assert.equal(result.stdout.trim(), 'ZenMux connected');
  assert.ok(await contact(f.original));
  assert.deepEqual(await read(f.credentialsFile), credentials);
  assert.deepEqual(f.requests, []);
});

test('a missing client ID or an invalid gateway record cannot start recovery', async t => {
  const f = await fixture(t);
  const clientId = f.env.ZENMUX_WORKBUDDY_CLIENT_ID;
  delete f.env.ZENMUX_WORKBUDDY_CLIENT_ID;
  await assert.rejects(f.run('status'), { code: 1 });
  f.env.ZENMUX_WORKBUDDY_CLIENT_ID = clientId;
  const invalid = { ...f.original, origin: f.original.origin + '/not-an-origin' };
  await write(join(f.env.ZENMUX_WORKBUDDY_HOME, 'gateway.json'), invalid);
  await assert.rejects(f.run('status'), { code: 1 });
  assert.deepEqual(await f.gateway(), invalid);
  assert.deepEqual(await f.models(), f.originalModels);
  assert.deepEqual(f.requests, []);
});

test('an active monitor recovers a later crash without another CLI or MCP call', async t => {
  const f = await fixture(t);
  await f.run('status');
  const first = await f.gateway();
  assert.ok(Number.isSafeInteger(first.pid) && first.pid > 1 && first.pid !== process.pid);
  const stop = monitorGateway(f.env, 75);
  try {
    await delay(120);
    process.kill(first.pid, 'SIGKILL');
    await until(async () => (await f.gateway()).pid !== first.pid && await contact(f.original),
      'the periodic health check did not recover a crashed gateway');
    assert.deepEqual(f.requests, []);
  } finally { stop(); }
});

test('legacy shutdown without a gateway record restores from the managed model and matching catalog source', async t => {
  const f = await fixture(t);
  const state = f.env.ZENMUX_WORKBUDDY_HOME;
  await rm(join(state, 'gateway.json'));
  await write(join(state, 'catalog.json'), {
    source: JSON.stringify([f.original.apiBase + '/models', f.env.ZENMUX_WORKBUDDY_PROTOCOL_CATALOG_URL]),
  });
  assert.match((await f.run('status')).stdout, /^ZenMux connected/);
  assert.ok(await contact(f.original));
  assert.equal((await f.gateway()).key, f.original.key);
  assert.deepEqual(await f.models(), f.originalModels);
  assert.deepEqual(f.requests, []);
});

test('concurrent status and MCP initialization share a gateway and respect an empty selection', { timeout: 20000 }, async t => {
  const f = await fixture(t, { empty: true });
  async function checkStatus() {
    assert.match((await f.run('status')).stdout, /^ZenMux connected/);
    return f.gateway();
  }
  // Wait for all clients even on failure so teardown cannot race a late restart.
  const results = await Promise.allSettled([f.initialize(), checkStatus(), checkStatus(), checkStatus()]);
  const [status, ...records] = results.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
  assert.match(await status(), /^ZenMux connected/);
  assert.ok(await contact(f.original));
  const first = records[0];
  assert.ok(Number.isSafeInteger(first.pid) && first.pid > 1);
  for (const record of records) {
    assert.equal(record.origin, f.original.origin);
    assert.equal(record.key, f.original.key);
    assert.equal(record.pid, first.pid);
  }
  assert.match((await f.run('status')).stdout, /^ZenMux connected/);
  assert.equal((await f.gateway()).pid, first.pid);
  assert.deepEqual(await f.models(), f.originalModels);
  assert.deepEqual(await read(f.selectionFile), { ids: [] });
  assert.deepEqual(f.requests, []);
});

for (const invalid of ['missing', 'refresh', 'client', 'apiBase']) {
  test('no automatic recovery for invalid state: ' + invalid, { timeout: 15000 }, async t => {
    const f = await fixture(t, { invalid });
    await assert.rejects(f.run('status'), { code: 1 });
    const status = await f.initialize();
    assert.match(await status(), /^ZenMux disconnected/);
    assert.equal(await contact(f.original), false);
    assert.deepEqual(await f.gateway(), f.original);
    assert.deepEqual(await f.models(), f.originalModels);
    assert.deepEqual(f.requests, []);
  });
}

test('port conflict rotates the key and updates only plugin-owned model connection fields', async t => {
  const f = await fixture(t, { occupied: true });
  assert.match((await f.run('status')).stdout, /^ZenMux connected/);
  const current = await f.gateway();
  assert.notEqual(current.origin, f.original.origin);
  assert.notEqual(current.key, f.original.key);
  assert.deepEqual(f.reservedKeys, []);
  assert.ok(await contact(current));
  assert.equal(await contact({ ...current, key: f.original.key }), false);
  const [manual, managed] = f.originalModels.models;
  assert.deepEqual(await f.models(), {
    ...f.originalModels,
    models: [manual, { ...managed, url: current.origin + '/v1/responses', apiKey: current.key }],
  });
  assert.deepEqual(f.requests, []);
});
