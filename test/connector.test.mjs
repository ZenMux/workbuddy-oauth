import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { configureModels, modelPrefix } from '../src/models.mjs';
import { gatewayRoutes, startGateway } from '../src/gateway.mjs';
import { getAccessToken, oauthConfig, oauthLogin } from '../src/oauth.mjs';

const oauthModel = modelPrefix + 'openai/gpt-5';
const execute = promisify(execFile);
const entry = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

for (const loginCommand of ['auth', 'login']) test(`WorkBuddy ${loginCommand} completes PKCE, rotates tokens, streams Responses and removes only its model`, { timeout: 15000 }, async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'zenmux-workbuddy-test-'));
  const modelPath = join(tmp, 'models.json');
  const previous = { id: 'openai/gpt-5', vendor: 'other-provider' };
  await writeFile(modelPath, JSON.stringify({ models: [previous], availableModels: [previous.id], extra: true }));
  const requests = [];
  const models = [
    { id: 'openai/gpt-5', display_name: 'GPT-5', publish_time: '2026-01-01' },
    { id: 'openai/newest', display_name: 'Newest', publish_time: '2026-01-04' },
    { id: 'deepseek/second', display_name: 'Second', publish_time: '2026-01-03' },
    { id: 'google/third', display_name: 'Third', publish_time: '2026-01-02' },
    { id: 'openai/image', display_name: 'Image', publish_time: '2026-01-05', output_modalities: ['image'] },
  ].map(row => ({ output_modalities: ['text'], ...row }));

  const mock = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    requests.push({ path: req.url, headers: req.headers, data });
    if (req.url === '/oauth/token') {
      const refresh = new URLSearchParams(data).get('grant_type') === 'refresh_token';
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        access_token: refresh ? 'mock-access-2' : 'mock-access-1',
        refresh_token: refresh ? 'mock-refresh-2' : 'mock-refresh-1',
        expires_in: refresh ? 3600 : 1,
      }));
    } else if (req.url === '/api/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: models }));
    } else if (req.url === '/protocols') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        data: models.map(row => ({ slug: row.id, suitable_api: 'chat.completions,responses' }))
          .concat({ slug: 'openai/missing', suitable_api: 'responses' }),
      }));
    } else if (req.url === '/oauth/revoke') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    } else if (req.url === '/api/v1/responses') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('event: response.output_text.delta\ndata: {"delta":"OK"}\n\n');
    } else res.writeHead(404).end();
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  const origin = 'http://127.0.0.1:' + mock.address().port;
  const env = { ...process.env,
    ZENMUX_WORKBUDDY_HOME: join(tmp, 'state'),
    ZENMUX_WORKBUDDY_MODELS_PATH: modelPath,
    ZENMUX_WORKBUDDY_OAUTH_ORIGIN: origin,
    ZENMUX_WORKBUDDY_OAUTH_BROWSER_ORIGIN: origin,
    ZENMUX_WORKBUDDY_CLIENT_ID: 'workbuddy-test-client',
    ZENMUX_API_BASE_URL: origin + '/api/v1',
    ZENMUX_WORKBUDDY_PROTOCOL_CATALOG_URL: origin + '/protocols',
  };
  const run = command => execute(process.execPath, [entry, command], { env, timeout: 5000 });
  t.after(async () => {
    await run('logout').catch(() => {});
    mock.closeAllConnections();
    await new Promise(resolve => mock.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });

  const auth = spawn(process.execPath, [entry, loginCommand], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(auth, 'exit');
  const [line] = await Promise.race([
    once(auth.stdout, 'data'),
    exited.then(([code]) => { throw new Error('Auth exited before returning a URL: ' + code); }),
  ]);
  if (loginCommand === 'login') assert.equal((await exited)[0], 0);
  const authorize = new URL(line.toString().trim());
  assert.equal(authorize.pathname, '/oauth/authorize');
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorize.searchParams.get('scope'), 'inference:invoke offline_access');
  const callback = new URL(authorize.searchParams.get('redirect_uri'));
  callback.searchParams.set('code', 'example-code');
  callback.searchParams.set('state', 'invalid-state');
  assert.equal((await fetch(callback)).status, 400);
  callback.searchParams.set('state', authorize.searchParams.get('state'));
  assert.equal((await fetch(callback)).status, 200);
  assert.equal((await exited)[0], 0);
  let status;
  for (let attempt = 0; attempt < 20 && !status; attempt++) {
    status = await run('status').then(result => result.stdout, () => null);
    if (!status) await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.match(status || '', /^ZenMux connected/);

  const token = new URLSearchParams(requests[0].data);
  assert.equal(createHash('sha256').update(token.get('code_verifier')).digest('base64url'), authorize.searchParams.get('code_challenge'));
  const saved = JSON.parse(await readFile(modelPath, 'utf8'));
  assert.deepEqual(saved.models[0], previous);
  assert.equal(saved.models[1].api, 'openai-responses');
  assert.deepEqual(saved.availableModels, [previous.id, ...['openai/newest', 'deepseek/second', 'google/third'].map(id => modelPrefix + id)]);
  const settingsUrl = (await run('models')).stdout.trim();
  const page = await fetch(settingsUrl);
  assert.equal(page.status, 200);
  const markup = await page.text();
  assert.match(markup, /openai\/gpt-5/);
  assert.doesNotMatch(markup, /openai\/(image|missing)/);
  const csrf = markup.match(/name="csrf" value="([^"]+)"/)[1];
  const form = new URLSearchParams({ model: 'openai/gpt-5', csrf });
  assert.equal((await fetch(settingsUrl, {
    method: 'POST', headers: { origin: 'https://example.test' }, body: form,
  })).status, 403);
  assert.equal((await fetch(settingsUrl, {
    method: 'POST', headers: { origin: 'null' },
    body: new URLSearchParams({ model: 'openai/gpt-5', csrf: 'wrong' }),
  })).status, 403);
  const savedFromWebView = await fetch(settingsUrl, {
    method: 'POST', headers: { origin: 'null' }, body: form,
  });
  assert.equal(savedFromWebView.status, 200);
  assert.equal(savedFromWebView.headers.get('access-control-allow-origin'), 'null');
  assert.match(await savedFromWebView.text(), /已保存 1 个模型/);
  assert.equal((await fetch(settingsUrl, {
    method: 'POST', headers: { origin: new URL(settingsUrl).origin }, body: form,
  })).status, 200);
  const chosen = JSON.parse(await readFile(modelPath, 'utf8'));
  assert.deepEqual(chosen.availableModels, [previous.id, oauthModel]);

  const mcpEntry = fileURLToPath(new URL('../src/mcp-status.mjs', import.meta.url));
  const widget = join(tmp, 'widget.html');
  await writeFile(widget, '<html>ZenMux 模型设置</html>');
  const mcp = spawn(process.execPath, [mcpEntry], {
    env: { ...env, ZENMUX_WORKBUDDY_WIDGET_PATH: widget },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
  const mcpExit = once(mcp, 'close');
  let id = 0;
  async function rpc(method, params) {
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const response = JSON.parse((await lines.next()).value);
    assert.equal(response.id, id);
    return response.result;
  }
  try {
    const initialized = await rpc('initialize', { protocolVersion: '2025-03-26' });
    assert.deepEqual(initialized.capabilities.resources, {});
    const { tools } = await rpc('tools/list');
    const uri = tools.find(tool => tool.name === 'zenmux_choose_models')._meta.ui.resourceUri;
    assert.deepEqual(tools.find(tool => tool.name === 'zenmux_save_models')._meta.ui.visibility, ['app']);
    assert.equal((await rpc('resources/read', { uri })).contents[0].mimeType, 'text/html;profile=mcp-app');
    const panel = (await rpc('tools/call', {
      name: 'zenmux_choose_models', arguments: { locale: 'en' },
    })).structuredContent;
    assert.equal(panel.locale, 'en');
    assert.deepEqual(panel.selected, ['openai/gpt-5']);
    assert.equal(panel.auto, false);
    assert.deepEqual(panel.defaults, ['openai/newest', 'deepseek/second', 'google/third']);
    assert.ok(!JSON.stringify(panel).includes('mock-access'));
    const invalid = await rpc('tools/call', { name: 'zenmux_save_models', arguments: { ticket: panel.ticket, ids: ['unknown/no-model'] } });
    assert.equal(invalid.isError, true);
    const savedPanel = await rpc('tools/call', { name: 'zenmux_save_models', arguments: { ticket: panel.ticket, ids: ['openai/gpt-5', 'openai/newest'] } });
    assert.equal(savedPanel.structuredContent.saved, true);
    const again = await rpc('tools/call', { name: 'zenmux_save_models', arguments: { ticket: panel.ticket, ids: [] } });
    assert.equal(again.isError, true);
    const updated = JSON.parse(await readFile(modelPath, 'utf8'));
    assert.deepEqual(updated.availableModels, [previous.id, oauthModel, modelPrefix + 'openai/newest']);
    const reset = await rpc('tools/call', {
      name: 'zenmux_save_models',
      arguments: { ticket: savedPanel.structuredContent.ticket, ids: panel.defaults, useDefaults: true },
    });
    assert.equal(reset.structuredContent.auto, true);
    assert.deepEqual(reset.structuredContent.selected, panel.defaults);
    const reloaded = await rpc('tools/call', { name: 'zenmux_choose_models' });
    assert.equal(reloaded.structuredContent.auto, true);
    assert.deepEqual(reloaded.structuredContent.selected, panel.defaults);
    const restored = JSON.parse(await readFile(modelPath, 'utf8'));
    assert.deepEqual(restored.availableModels, saved.availableModels);
  } finally {
    mcp.stdin.end();
    await mcpExit;
  }
  assert.ok(!JSON.stringify(saved).includes('mock-access'));
  assert.ok(!JSON.stringify(saved).includes('mock-refresh'));
  if (process.platform !== 'win32') {
    assert.equal((await stat(join(env.ZENMUX_WORKBUDDY_HOME, 'credentials.json'))).mode & 0o777, 0o600);
  }
  const model = chosen.models[1];
  assert.equal((await fetch(model.url, { method: 'POST' })).status, 401);
  const response = await fetch(model.url, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + model.apiKey, 'content-type': 'application/json',
      'X-Conversation-ID': 'wb-chat-123',
    },
    body: JSON.stringify({ model: model.id, input: 'Reply OK', stream: true }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  assert.match(await response.text(), /"delta":"OK"/);
  const refresh = requests.find(row => new URLSearchParams(row.data).get('grant_type') === 'refresh_token');
  const inference = requests.find(row => row.path === '/api/v1/responses');
  assert.equal(new URLSearchParams(refresh.data).get('refresh_token'), 'mock-refresh-1');
  assert.equal(inference.headers.authorization, 'Bearer mock-access-2');
  assert.equal(inference.headers['x-title'], 'workbuddy');
  assert.equal(inference.headers['x-zenmux-session-id'], 'wb-chat-123');
  assert.equal(inference.headers['x-conversation-id'], undefined);
  for (const request of requests.filter(row => row !== inference)) {
    assert.equal(request.headers['x-zenmux-session-id'], undefined);
  }
  assert.equal(JSON.parse(inference.data).model, 'openai/gpt-5');

  await run('logout');
  assert.equal(new URLSearchParams(requests.find(row => row.path === '/oauth/revoke').data).get('token'), 'mock-refresh-2');
  await assert.rejects(run('status'), { code: 1 });
  assert.deepEqual(JSON.parse(await readFile(modelPath, 'utf8')), { models: [previous], availableModels: [previous.id], extra: true });
});

test('chat routes use the WorkBuddy conversation ID and isolate sessions across requests', async t => {
  const gateway = await startGateway({}, {
    getAccessToken: async () => ({ accessToken: 'test-token' }),
    fetch: async (url, options) => Response.json(options.headers),
  });
  t.after(() => gateway.close());
  const id = 'd4bb5cb2-6c0e-413b-9361-7350c2a5c7df';
  const requests = [
    ['responses', { 'X-Conversation-ID': id }, id],
    ['chat/completions', { 'x-conversation-id': id }, id],
    ['responses', { 'x-Conversation-Id': 'next', 'X-ZenMux-Session-Id': 'old' }, 'next'],
    ['responses', { 'X-ZenMux-Session-Id': 'legacy' }, 'legacy'],
    ['responses', { 'X-Conversation-ID': 'a'.repeat(128) }, 'a'.repeat(128)],
    ['responses', { 'X-Conversation-ID': 'a'.repeat(129) }, undefined],
    ['responses', { 'X-Conversation-ID': '   ' }, undefined],
    ['responses', { 'X-Conversation-ID': 'first, second' }, undefined],
    ['responses', {}, undefined],
  ];
  await Promise.all(requests.map(async ([route, incoming, expected], index) => {
    const response = await fetch(gateway.openai + '/' + route, {
      method: 'POST', headers: {
        authorization: 'Bearer ' + gateway.key, 'content-type': 'application/json',
        'X-Conversation-Request-ID': 'request-' + index, 'X-Conversation-Message-ID': 'message-' + index,
        'X-Session-ID': 'not-a-conversation', ...incoming,
      },
      body: JSON.stringify({ model: oauthModel }),
    });
    assert.equal(response.status, 200);
    const headers = new Headers(await response.json());
    assert.equal(headers.get('x-title'), 'workbuddy');
    assert.equal(headers.get('x-zenmux-session-id'), expected ?? null);
    for (const header of ['X-Conversation-ID', 'X-Conversation-Request-ID', 'X-Conversation-Message-ID', 'X-Session-ID']) {
      assert.equal(headers.has(header), false);
    }
  }));
});

test('configuration refuses to overwrite an unmanaged entry using the OAuth model ID', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'zenmux-workbuddy-models-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const path = join(tmp, 'models.json');
  const original = JSON.stringify([{ id: oauthModel, vendor: 'custom' }]);
  await writeFile(path, original);
  await assert.rejects(configureModels({ ZENMUX_WORKBUDDY_MODELS_PATH: path }, { origin: 'http://127.0.0.1:12345' }, [{ id: 'openai/gpt-5' }]), /already has/);
  assert.equal(await readFile(path, 'utf8'), original);
});

test('status connector advertises a read-only tool and reports disconnected without credentials', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'zenmux-workbuddy-mcp-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../src/mcp-status.mjs', import.meta.url));
  const child = spawn(process.execPath, [cli], {
    env: { ...process.env, ZENMUX_WORKBUDDY_HOME: tmp },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const closed = once(child, 'close');
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  const messages = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'zenmux_connection_status' } },
  ];
  child.stdin.end(messages.map(message => JSON.stringify({ jsonrpc: '2.0', ...message })).join('\n') + '\n');
  assert.equal((await closed)[0], 0);
  const [initialized, tools, status] = stdout.trim().split('\n').map(JSON.parse);
  assert.equal(initialized.result.protocolVersion, '2025-03-26');
  assert.deepEqual(tools.result.tools.map(tool => tool.name), [
    'zenmux_connection_status', 'zenmux_choose_models', 'zenmux_save_models',
    'zenmux_imagegen', 'zenmux_image_status', 'zenmux_choose_image_model', 'zenmux_image_default',
  ]);
  assert.match(status.result.content[0].text, /^ZenMux disconnected/);
});


test('manual API host selection routes token and inference requests while keeping browser URLs', async t => {
  const state = await mkdtemp(join(tmpdir(), 'zenmux-workbuddy-routing-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const env = {
    ZENMUX_WORKBUDDY_HOME: state,
    ZENMUX_WORKBUDDY_CLIENT_ID: 'workbuddy-test',
  };
  assert.equal(oauthConfig(env).tokenUrl, 'https://zenmux.ai/oauth/token');
  assert.equal(gatewayRoutes(env).get('POST /v1/responses'), 'https://zenmux.ai/api/v1/responses');
  env.ZENMUX_API_BASE_URL = 'https://zenmux.dev/api/v1';
  const routes = gatewayRoutes(env);
  assert.equal(routes.get('POST /v1/responses'), 'https://zenmux.dev/api/v1/responses');
  assert.equal(routes.get('GET /v1/models'), 'https://zenmux.dev/api/v1/models');
  let completion;
  const grants = [];
  const exchange = async (url, request) => {
    assert.equal(url, 'https://zenmux.dev/oauth/token');
    grants.push(new URLSearchParams(request.body).get('grant_type'));
    return Response.json({ access_token: 'mock-access', refresh_token: 'mock-refresh', expires_in: 1 });
  };
  await oauthLogin(env, {
    log() {},
    fetch: exchange,
    onAuthorize: async link => {
      const auth = new URL(link);
      assert.equal(auth.origin + auth.pathname, 'https://zenmux.ai/oauth/authorize');
      const callback = new URL(auth.searchParams.get('redirect_uri'));
      assert.equal(callback.hostname, '127.0.0.1');
      callback.searchParams.set('state', auth.searchParams.get('state'));
      callback.searchParams.set('code', 'test-code');
      const response = await fetch(callback);
      completion = await response.text();
    },
  });
  await getAccessToken(env, exchange);
  assert.ok(completion.includes('https://zenmux.ai/platform/oauth-completed'));
  assert.deepEqual(grants, ['authorization_code', 'refresh_token']);
});
