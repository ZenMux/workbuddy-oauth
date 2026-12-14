import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../src/mcp-status.mjs', import.meta.url));
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRz0AAAAASUVORK5CYII=';
const first = 'test/draw';
const second = 'test/compare';
const picker = 'zenmux_choose_image_model';
const generate = 'zenmux_imagegen';
const status = 'zenmux_image_status';
const save = 'zenmux_image_default';

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'zenmux-image-'));
  const children = [];
  const requests = [];
  const gate = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ url: req.url, headers: req.headers, body });
    const send = (value, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.url === '/oauth/token') {
      return send({ access_token: 'mock-access', refresh_token: 'mock-rotated', expires_in: 3600 });
    }
    if (req.url === '/metadata') return send({ data: [] });
    if (req.headers.authorization !== 'Bearer mock-access' || req.headers['x-title'] !== 'workbuddy') {
      return send({}, 401);
    }
    if (req.url === '/api/vertex-ai/v1beta/models') return send({ models: [] });
    if (req.url === '/api/v1/models') return send({ data: [
      { id: 'test/chat', output_modalities: ['text'] },
      { id: second, output_modalities: ['image'], created: 1 },
      { id: first, output_modalities: ['image'], input_modalities: ['text', 'image'], created: 2 },
    ] });
    if (req.url === '/api/v1/images/generations' || req.url === '/api/v1/images/edits') {
      await gate.promise;
      if (JSON.parse(body).model === second) return send({ error: 'private-provider-message' }, 503);
      return send({ data: [{ b64_json: png }] });
    }
    send({}, 404);
  });
  t.after(async () => {
    gate.resolve();
    await Promise.all(children.map(({ child, closed }) => {
      child.stdin.end();
      return closed;
    }));
    server.close();
    server.closeAllConnections();
    await rm(home, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  // Ignore the system proxy and block accidental non-loopback requests.
  const env = {
    HTTP_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1',
    ZENMUX_WORKBUDDY_HOME: home,
    ZENMUX_WORKBUDDY_IMAGE_DIR: join(home, 'output'),
    ZENMUX_WORKBUDDY_MODELS_PATH: join(home, 'models.json'),
    ZENMUX_WORKBUDDY_IMAGE_WIDGET_PATH: join(home, 'image-widget.html'),
    ZENMUX_WORKBUDDY_CLIENT_ID: 'mock-client',
    ZENMUX_WORKBUDDY_OAUTH_ORIGIN: origin,
    ZENMUX_API_BASE_URL: origin + '/api/v1',
    ZENMUX_WORKBUDDY_IMAGE_CATALOG_URL: origin + '/metadata',
  };
  await writeFile(env.ZENMUX_WORKBUDDY_IMAGE_WIDGET_PATH, '<html>Image Model</html>');
  const login = () => writeFile(join(home, 'credentials.json'), JSON.stringify({
    origin, client_id: env.ZENMUX_WORKBUDDY_CLIENT_ID, expires_at: 0,
    access_token: 'mock-expired', refresh_token: 'mock-refresh',
  }));
  async function client(wait = 2000) {
    const child = spawn(process.execPath, [entry], { env: { ...env, ZENMUX_WORKBUDDY_IMAGE_WAIT_MS: String(wait) }, signal: t.signal });
    children.push({ child, closed: once(child, 'close') });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let id = 0;
    async function rpc(method, params) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
      const { value } = await lines.next();
      assert.ok(value, 'MCP process exited before replying');
      assert.doesNotMatch(value, /mock-(access|expired|refresh|rotated)|private-provider-message/);
      const response = JSON.parse(value);
      assert.equal(response.id, id);
      if (response.error) throw Object.assign(new Error(response.error.message), { code: response.error.code });
      return response.result;
    }
    await rpc('initialize', { protocolVersion: '2025-06-18' });
    return {
      rpc,
      interrupt: async () => {
        child.kill();
        await once(child, 'close');
      },
      call: (name, args = {}) => rpc('tools/call', { name, arguments: args }),
      read: async uri => (await rpc('resources/read', { uri })).contents[0],
    };
  }
  const submissions = () => requests.filter(req => req.url.startsWith('/api/v1/images/'));
  return { home, client, login, requests, submissions, release: gate.resolve };
}

test('only the image model picker opens a card, with independent defaults and automatic selection', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const chat = join(f.home, 'models.json');
  const selection = join(f.home, 'models-selection.json');
  const original = '{"availableModels":["test/chat"]}';
  const selected = '{"ids":["test/chat"]}';
  await writeFile(chat, original);
  await writeFile(selection, selected);
  const { rpc, call, read } = await f.client();
  const { tools } = await rpc('tools/list');
  const ui = name => tools.find(tool => tool.name === name)._meta?.ui;
  assert.deepEqual(ui(save).visibility, ['app']);
  assert.equal(ui(generate), undefined);
  assert.equal(ui(status), undefined);
  assert.equal(tools.some(tool => tool.name === 'zenmux_image_studio'), false);
  const uri = ui(picker).resourceUri;
  assert.deepEqual((await rpc('resources/list')).resources.map(r => r.uri), ['ui://zenmux-workbuddy/models', uri]);
  assert.equal((await read(uri)).text, '<html>Image Model</html>');
  await assert.rejects(read('ui://zenmux-workbuddy/image'), { code: -32002 });
  assert.equal((await call(picker)).structuredContent.error, 'login');
  assert.equal((await call(generate, { prompt: 'Sun' })).structuredContent.error, 'login');
  assert.equal(f.requests.length, 0);
  await f.login();
  const panel = (await call(picker, { locale: 'en' })).structuredContent;
  assert.deepEqual(panel.models.map(model => model.id), [first, second]);
  assert.equal(panel.locale, 'en');
  assert.equal(panel.auto, true);
  assert.equal(panel.defaultModel, first);
  assert.equal(f.requests.find(req => req.url === '/metadata').headers.authorization, undefined);
  const change = model => call(save, { ticket: panel.ticket, model });
  assert.equal((await change('test/chat')).isError, true);
  assert.deepEqual((await change(second)).structuredContent, { defaultModel: second, auto: false });
  const next = await f.client();
  const reopened = (await next.call(picker)).structuredContent;
  assert.equal(reopened.defaultModel, second);
  assert.equal(reopened.auto, false);
  assert.equal((await next.call(save, { ticket: panel.ticket, model: first })).structuredContent.error, 'expired');
  assert.deepEqual((await change('')).structuredContent, { defaultModel: first, auto: true });
  await writeFile(join(f.home, 'image-model.json'), JSON.stringify({ id: 'test/retired' }));
  const list = (await next.call(generate, { list_models: true, prompt: 'List models' })).structuredContent;
  assert.equal(list.defaultModel, first);
  assert.equal(list.auto, true);
  assert.equal(f.requests.filter(req => req.url === '/oauth/token').length, 1);
  assert.equal(f.submissions().length, 0);
  assert.equal(await readFile(chat, 'utf8'), original);
  assert.equal(await readFile(selection, 'utf8'), selected);
});

test('one prompt directly generates a local file and an edit can reuse its path without a card', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  await f.login();
  f.release();
  const { call } = await f.client();
  const request = { prompt: 'Sun', request_id: 'draw-once' };
  const image = await call(generate, request);
  assert.equal(image.isError, false);
  assert.equal(image.structuredContent.status, 'completed');
  assert.equal(image._meta, undefined);
  const [item] = image.structuredContent.images;
  assert.ok(item.localPath.startsWith(join(f.home, 'output')));
  assert.equal(await readFile(item.localPath, 'base64'), png);
  assert.ok(image.content[0].text.includes(item.localPath));
  assert.match(image.content[0].text, /present_files/);
  assert.ok(!JSON.stringify(image).includes(png));
  assert.equal((await call(generate, request)).structuredContent.task_id, image.structuredContent.task_id);
  assert.equal(f.submissions().length, 1);
  assert.equal(JSON.parse(f.submissions()[0].body).model, first);
  const edit = await call(generate, { prompt: 'Add a cloud', images: [item.localPath] });
  assert.equal(edit.structuredContent.status, 'completed');
  assert.notEqual(edit.structuredContent.images[0].localPath, item.localPath);
  assert.equal(f.submissions().length, 2);
  assert.equal(f.submissions()[1].url, '/api/v1/images/edits');
  assert.deepEqual(JSON.parse(f.submissions()[1].body).images, [{ image_url: 'data:image/png;base64,' + png }]);
  const file = join(f.home, 'image-jobs', edit.structuredContent.task_id, 'job.json');
  const json = await readFile(file, 'utf8');
  assert.ok(!json.includes(png) && !json.includes('Add a cloud'));
  await writeFile(file, JSON.stringify({ ...JSON.parse(json), expires: Date.now() - 1 }));
  assert.equal((await call(status, { task_id: edit.structuredContent.task_id })).isError, true);
  assert.equal(await readFile(edit.structuredContent.images[0].localPath, 'base64'), png);
});

test('a one-off model overrides the saved choice without silently switching or retrying on errors', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  await f.login();
  f.release();
  const { call } = await f.client();
  const { ticket } = (await call(picker)).structuredContent;
  await call(save, { ticket, model: second });
  const failed = await call(generate, { prompt: 'Sun' });
  assert.equal(failed.isError, true);
  assert.equal(failed.structuredContent.status, 'failed');
  assert.equal(f.submissions().length, 1);
  assert.equal(JSON.parse(f.submissions()[0].body).model, second);
  const done = await call(generate, { prompt: 'Sun', model: first });
  assert.equal(done.structuredContent.status, 'completed');
  assert.equal((await call(picker)).structuredContent.defaultModel, second);
  assert.equal(f.submissions().length, 2);
});

test('invalid or ambiguous requests never generate, and an explicit comparison retains partial results', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  await f.login();
  f.release();
  const { call } = await f.client();
  for (const invalid of [
    { prompt: '  ' }, { request_id: '' }, { models: [] }, { model: 'test/chat' }, { list_models: 'true' },
    { models: [first, first] }, { model: first, models: [first, second] }, { count: 0 }, { count: 5 },
    { models: [first, second], count: 3 }, { size: 'invalid' }, { aspect_ratio: '1:1' },
    { images: ['file.png'] }, { images: ['https://example.com/test.png'] }, { images: ['a', 'b'] },
    { model: second, images: ['test.png'] }, { output_dir: '/tmp' },
  ]) assert.equal((await call(generate, { prompt: 'Sun', ...invalid })).isError, true);
  assert.equal((await call(status, { task_id: '../credentials.json' })).isError, true);
  assert.equal(f.submissions().length, 0);
  const response = await call(generate, { prompt: 'Sun', models: [first, second] });
  assert.equal(response.structuredContent.status, 'partial');
  const [success, failure] = response.structuredContent.results;
  assert.equal(success.images.length, 1);
  assert.equal(failure.model, second);
  assert.ok(failure.error);
  assert.equal(f.submissions().length, 2);
});

test('pending work survives an MCP restart and status reads never resubmit the image', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  await f.login();
  const submitter = await f.client(0);
  const request = { prompt: 'Sun', request_id: 'same-workbuddy-message' };
  const started = (await submitter.call(generate, request)).structuredContent;
  assert.equal(started.status, 'pending');
  await submitter.interrupt();
  const { call } = await f.client(50);
  assert.equal((await call(generate, request)).structuredContent.task_id, started.task_id);
  const poll = async () => (await call(status, { task_id: started.task_id })).structuredContent;
  assert.equal((await poll()).status, 'pending');
  f.release();
  let result = await poll();
  while (result.status === 'pending') {
    await delay(20);
    result = await poll();
  }
  assert.equal(result.status, 'completed');
  assert.equal(await readFile(result.images[0].localPath, 'base64'), png);
  assert.equal(f.submissions().length, 1);
});
