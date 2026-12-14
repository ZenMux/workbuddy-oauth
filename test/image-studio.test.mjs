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
import { generate as generateFromCard } from '../ui/image-request.mjs';

const entry = fileURLToPath(new URL('../src/mcp-status.mjs', import.meta.url));
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRz0AAAAASUVORK5CYII=';
const first = 'test/draw';
const second = 'test/compare';
const studio = 'zenmux_image_studio';
const generate = 'zenmux_image_generate';
const save = 'zenmux_image_default';

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'zenmux-studio-'));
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
    ZENMUX_WORKBUDDY_MODELS_PATH: join(home, 'models.json'),
    ZENMUX_WORKBUDDY_IMAGE_WIDGET_PATH: join(home, 'image-widget.html'),
    ZENMUX_WORKBUDDY_CLIENT_ID: 'mock-client',
    ZENMUX_WORKBUDDY_OAUTH_ORIGIN: origin,
    ZENMUX_API_BASE_URL: origin + '/api/v1',
    ZENMUX_WORKBUDDY_IMAGE_CATALOG_URL: origin + '/metadata',
  };
  await writeFile(env.ZENMUX_WORKBUDDY_IMAGE_WIDGET_PATH, '<html>Image Studio</html>');
  const login = () => writeFile(join(home, 'credentials.json'), JSON.stringify({
    origin, client_id: env.ZENMUX_WORKBUDDY_CLIENT_ID, expires_at: 0,
    access_token: 'mock-expired', refresh_token: 'mock-refresh',
  }));
  async function client() {
    const child = spawn(process.execPath, [entry], { env, signal: t.signal });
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

async function waitForResults(read, uri) {
  for (;;) {
    const { results } = JSON.parse((await read(uri)).text);
    if (results !== null) return results;
    await delay(20);
  }
}

test('the image card requires OAuth and saves its own default without changing chat models', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const chat = join(f.home, 'models.json');
  const selection = join(f.home, 'models-selection.json');
  const original = '{"availableModels":["test/chat"]}\n';
  const selected = '{"ids":["test/chat"]}\n';
  await writeFile(chat, original);
  await writeFile(selection, selected);
  const { rpc, call, read } = await f.client();
  const { tools } = await rpc('tools/list');
  const ui = name => tools.find(tool => tool.name === name)._meta.ui;
  assert.deepEqual(ui(save).visibility, ['app']);
  assert.deepEqual(ui(generate).visibility, ['app']);
  const uri = ui(studio).resourceUri;
  assert.ok((await rpc('resources/list')).resources.some(resource => resource.uri === uri));
  const widget = await read(uri);
  assert.equal(widget.mimeType, 'text/html;profile=mcp-app');
  assert.equal(widget.text, '<html>Image Studio</html>');
  assert.equal((await call(studio)).structuredContent.error, 'login');
  assert.equal(f.requests.length, 0);

  await f.login();
  const opened = await call(studio, { locale: 'en', prompt: 'Sun', modelId: second });
  assert.equal(opened._meta.ui.resourceUri, uri);
  const panel = opened.structuredContent;
  assert.deepEqual(panel.models.map(model => model.id), [first, second]);
  assert.equal(panel.locale, 'en');
  assert.equal(panel.prompt, 'Sun');
  assert.equal(panel.defaultModel, first);
  assert.equal(panel.modelId, second);
  assert.equal(f.requests.find(req => req.url === '/metadata').headers.authorization, undefined);
  const change = model => call(save, { ticket: panel.ticket, model });
  assert.equal((await change('test/chat')).isError, true);
  assert.equal((await change(second)).structuredContent.defaultModel, second);
  const next = await f.client();
  const reopened = (await next.call(studio)).structuredContent;
  assert.equal(reopened.defaultModel, second);
  assert.equal(reopened.modelId, second);
  assert.equal((await next.call(save, { ticket: panel.ticket, model: first })).structuredContent.error, 'expired');
  assert.equal(f.requests.filter(req => req.url === '/oauth/token').length, 1);
  assert.equal(f.submissions().length, 0);
  assert.equal(await readFile(chat, 'utf8'), original);
  assert.equal(await readFile(selection, 'utf8'), selected);
});

test('a short drawing request opens with the newest model even if a saved model disappeared', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  await f.login();
  const { call } = await f.client();
  for (const saved of [undefined, 'test/retired']) {
    if (saved) await writeFile(join(f.home, 'image-model.json'), JSON.stringify({ id: saved }));
    const { structuredContent: panel } = await call(studio, { locale: 'zh' });
    assert.equal(panel.prompt, '');
    assert.equal(panel.modelId, first);
    assert.equal(panel.defaultModel, first);
    assert.equal(f.submissions().length, 0);
  }
});

test('image submissions reject invalid options, deduplicate retries and expose partial results across MCP processes', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  await f.login();
  const { call } = await f.client();
  const { ticket } = (await call(studio, { locale: 'en' })).structuredContent;
  const a = { id: first, count: 1 };
  const b = { id: second, count: 1 };
  const submit = overrides => call(generate, { ticket, requestId: 'compare', prompt: 'Sun', models: [a, b], ...overrides });
  for (const invalid of [
    { ticket: 'forged' }, { prompt: '  ' }, { requestId: '' }, { models: [] },
    { models: [a, a] }, { models: [{ ...a, id: 'test/chat' }] }, { models: [{ ...a, count: 0 }] },
    { models: [{ ...a, count: 4 }, b] }, { models: [{ ...a, size: 'invalid' }] },
    { reference: { data: png, mimeType: 'image/png' } }, // second model cannot edit
  ]) assert.equal((await submit(invalid)).isError, true);
  assert.equal(f.submissions().length, 0);

  const started = await submit();
  const { jobUri } = started.structuredContent;
  assert.ok(jobUri);
  assert.equal((await submit()).structuredContent.jobUri, jobUri);
  assert.equal((await submit({ requestId: 'other' })).structuredContent.error, 'busy');
  const { read } = await f.client();
  assert.equal(JSON.parse((await read(jobUri)).text).results, null);
  f.release();
  const completed = await waitForResults(read, jobUri);
  const [success, failure] = completed;
  assert.equal(success.model, first);
  assert.equal(success.images.length, 1);
  assert.equal(failure.model, second);
  assert.deepEqual(failure.images, []);
  assert.ok(failure.error);
  assert.ok(!JSON.stringify(completed).includes(png));
  const image = await read(success.images[0].uri);
  assert.equal(image.mimeType, 'image/png');
  assert.equal(image.blob, png);
  await assert.rejects(read(jobUri + '/1'), { code: -32002 });
  await assert.rejects(read(jobUri + '/../credentials.json'), { code: -32002 });
  assert.equal((await submit()).structuredContent.jobUri, jobUri);
  assert.deepEqual(f.submissions().map(req => JSON.parse(req.body).model).sort(), [first, second].sort());
});

test('a running generation survives termination of the submitting WorkBuddy MCP process', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  await f.login();
  const submitter = await f.client();
  const { ticket } = (await submitter.call(studio)).structuredContent;
  const { jobUri } = (await submitter.call(generate, {
    ticket, requestId: 'detached', prompt: 'Sun', models: [{ id: first, count: 1 }],
  })).structuredContent;
  await submitter.interrupt();
  const { read } = await f.client();
  assert.equal(JSON.parse((await read(jobUri)).text).results, null);
  f.release();
  const [result] = await waitForResults(read, jobUri);
  assert.equal((await read(result.images[0].uri)).blob, png);
  assert.equal(f.submissions().length, 1);
});

test('the card recovers a dropped resource read without another generation', async () => {
  const jobUri = 'zenmux-image://jobs/' + 'x'.repeat(32);
  let submitted = 0, reads = 0;
  const app = {
    async callServerTool({ name }) {
      assert.equal(name, generate);
      submitted++;
      return { structuredContent: { jobUri } };
    },
    async readServerResource({ uri }) {
      if (++reads === 1) throw new Error('connection closed');
      const mimeType = 'image/png';
      const results = [{ model: first, images: [{ uri: jobUri + '/0', mimeType }] }];
      return { contents: [uri === jobUri ? { uri, text: JSON.stringify({ results }) } : { uri, mimeType, blob: png }] };
    },
  };
  const output = await generateFromCard(app, {});
  assert.equal(output.structuredContent.results[0].images[0].data, png);
  assert.equal(submitted, 1);
  assert.equal(reads, 3);
});

test('reference edits keep image data out of tool responses and expire both resource handles', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  await f.login();
  f.release();
  const { call, read } = await f.client();
  const { ticket } = (await call(studio)).structuredContent;
  const started = await call(generate, {
    ticket, requestId: 'edit', prompt: 'Add a sun', models: [{ id: first, count: 1 }],
    reference: { mimeType: 'image/png', data: png },
  });
  assert.ok(!JSON.stringify(started).includes(png));
  const { jobUri } = started.structuredContent;
  const [result] = await waitForResults(read, jobUri);
  assert.equal(f.submissions().length, 1);
  const [edit] = f.submissions();
  assert.equal(edit.url, '/api/v1/images/edits');
  assert.deepEqual(JSON.parse(edit.body).images, [{ image_url: 'data:image/png;base64,' + png }]);
  const [{ uri }] = result.images;
  assert.equal((await read(uri)).blob, png);

  const jobId = new URL(jobUri).pathname.slice(1);
  assert.match(jobId, /^[\w-]{32}$/);
  const file = join(f.home, 'image-jobs', jobId, 'job.json');
  const job = JSON.parse(await readFile(file, 'utf8'));
  assert.ok(!JSON.stringify(job).includes(png));
  await writeFile(file, JSON.stringify({ ...job, expires: Date.now() - 1 }));
  await assert.rejects(read(jobUri), { code: -32002 });
  await assert.rejects(read(uri), { code: -32002 });
});
