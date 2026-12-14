import { fork } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { loadImageCatalog } from './image-catalog.mjs';
import { readReference } from './image-files.mjs';
import { cleanImageJobs, waitForImageJob } from './image-results.mjs';
import { oauthStatus } from './oauth.mjs';
import { atomicJson, readOptional, stateDirectory } from './storage.mjs';

export const imageResource = {
  uri: 'ui://zenmux-workbuddy/image-model',
  name: 'ZenMux Image Model',
  mimeType: 'text/html;profile=mcp-app',
};

const locale = { type: 'string', enum: ['zh', 'en'] };
const modelId = { type: 'string', minLength: 1, maxLength: 256 };
const settings = {
  prompt: { type: 'string', maxLength: 32000, description: 'Describe the requested image or edit. Required for generation.' },
  images: {
    type: 'array', maxItems: 1, items: { type: 'string', minLength: 1 },
    description: 'One absolute local PNG, JPEG or WebP path supplied by the user for editing. Omit for text to image.',
  },
  model: { ...modelId, description: 'Exact ZenMux model ID only if requested. Omit to use the saved preference or newest compatible model.' },
  models: { type: 'array', minItems: 2, maxItems: 3, uniqueItems: true, items: modelId, description: 'Only for an explicit comparison. Use instead of model.' },
  list_models: { type: 'boolean', description: 'Only list available image models and capabilities. Does not generate.' },
  count: { type: 'integer', minimum: 1, maximum: 4, description: 'Images per model. Defaults to one, four total maximum.' },
  resolution: { type: 'string', description: 'Resolution tier, e.g. 1K. Use resolution or size.' },
  size: { type: 'string', description: 'Model-supported size, e.g. 1024x1024.' },
  aspect_ratio: { type: 'string', description: 'Supported aspect ratio such as 16:9.' },
  quality: { type: 'string' },
  request_id: { type: 'string', minLength: 1, maxLength: 100, description: 'Optional stable key for deduplicating the same submission.' },
  locale,
};

export const imageTools = [
  {
    name: 'zenmux_imagegen', title: 'ZenMux ImageGen',
    description: '用 ZenMux 直接生图或改图。Generate or edit images in chat with ZenMux. Returns local files for present_files. Uses ZenMux credits. Never retry automatically.',
    inputSchema: { type: 'object', additionalProperties: false, properties: settings },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'zenmux_image_status', title: 'ZenMux Image Status',
    description: 'Wait for a pending ZenMux ImageGen task without submitting another generation.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['task_id'],
      properties: { task_id: { type: 'string', pattern: '^[A-Za-z0-9_-]{32}$' }, locale } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'zenmux_choose_image_model', title: 'ZenMux Image Model',
    description: '选择 ZenMux 绘图模型。Only open the image model picker when the user asks to choose or change their default image model.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { locale } },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: imageResource.uri } },
  },
  {
    name: 'zenmux_image_default',
    description: 'Save the default ZenMux image model selected by the user.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { ticket: { type: 'string' }, model: { type: 'string', maxLength: 256 } },
      required: ['ticket', 'model'],
    },
    _meta: { ui: { visibility: ['app'] } },
  },
];

function reply(text, structuredContent, isError = false) {
  return { content: [{ type: 'text', text }], structuredContent, isError };
}

function failure(code, text) {
  return reply(text, { error: code }, true);
}

function preference(models, saved) {
  const pinned = models.find(model => model.id === saved?.id);
  const latest = models.find(model => model.supportsGenerate);
  return { defaultModel: (pinned || latest || models[0]).id, auto: !pinned };
}

function resolveInput(args, catalog, saved) {
  if (Object.keys(args).some(key => !Object.hasOwn(settings, key)) ||
      typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.length > 32000 ||
      (args.list_models !== undefined && args.list_models !== false)) return;
  if (args.images !== undefined && (!Array.isArray(args.images) || args.images.length > 1 ||
      args.images.some(path => typeof path !== 'string' || !path.trim()))) return;
  if (args.request_id !== undefined && (typeof args.request_id !== 'string' || !args.request_id || args.request_id.length > 100)) return;
  if (args.size !== undefined && args.resolution !== undefined) return;
  const editing = !!args.images?.length;
  const capable = model => editing ? model.supportsEdit : model.supportsGenerate;
  const chosen = args.model ?? catalog.find(m => m.id === saved?.id)?.id ?? catalog.find(capable)?.id;
  const ids = args.models === undefined ? [chosen] : args.models;
  if (!Array.isArray(ids) || !ids.length || ids.length > 3 || new Set(ids).size !== ids.length ||
      (args.models !== undefined && (ids.length < 2 || args.model !== undefined)) || args.model === null) return;
  const count = args.count === undefined ? 1 : args.count;
  if (!Number.isInteger(count) || count < 1 || count * ids.length > 4) return;
  const models = ids.map(id => catalog.find(model => model.id === id));
  const input = { prompt: args.prompt.trim(), count, size: args.size ?? args.resolution,
    quality: args.quality, aspectRatio: args.aspect_ratio };
  for (const model of models) {
    if (!model || !capable(model)) return;
    for (const [value, options] of [[input.size, model.sizes], [input.quality, model.qualities], [input.aspectRatio, model.aspectRatios]]) {
      if (value !== undefined && !options.includes(value)) return;
    }
  }
  return { models, input };
}

// Wait for a durable job handle before returning to WorkBuddy. Never retry
// the submit action, including when the application closes mid-generation.
function launchWorker(env, payload) {
  return new Promise((resolve, reject) => {
    const worker = fork(new URL('./image-worker.mjs', import.meta.url), [], {
      env, execArgv: [], detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const timer = setTimeout(() => {
      worker.kill();
      reject(new Error('Image worker did not start.'));
    }, 10000);
    const fail = () => {
      clearTimeout(timer);
      reject(new Error('Image worker unavailable.'));
    };
    worker.once('error', fail);
    worker.once('exit', fail);
    worker.once('message', ({ id }) => {
      clearTimeout(timer);
      worker.off('exit', fail);
      worker.unref();
      worker.channel?.unref();
      resolve({ worker, id });
    });
    worker.send(payload, error => { if (error) fail(); });
  });
}

async function resultFor(env, id, en) {
  // A normal chat tool can await the worker directly. A slow provider can
  // finish in the background and the same job is readable from a new process.
  const wait = Number(env.ZENMUX_WORKBUDDY_IMAGE_WAIT_MS ?? 45000);
  const results = await waitForImageJob(env, id, Number.isFinite(wait) ? Math.min(wait, 45000) : 45000);
  if (results === null) {
    return reply('Still generating. Call zenmux_image_status with task_id ' + id + '. Do not resubmit.',
      { status: 'pending', task_id: id });
  }
  if (!results) return failure('unavailable', en
    ? 'Job unavailable. Check usage before retrying.'
    : '无法获取任务状态，请先核对用量再重试。');
  const images = results.flatMap(r => r.images);
  const errors = results.filter(r => r.error);
  const status = !images.length ? 'failed' : errors.length ? 'partial' : 'completed';
  const lines = results.flatMap(r => [
    r.model, ...r.images.map(image => image.localPath), ...(r.error ? [r.error] : []),
  ]);
  if (images.length) lines.push('Present these images together with present_files using their absolute paths.');
  if (errors.length) lines.push('Do not regenerate automatically.');
  return reply(lines.join('\n'), { status, task_id: id, images, results }, !images.length);
}

export function createImageTools(env) {
  const panels = new Map();
  let inFlight = 0;
  const file = join(stateDirectory(env), 'image-model.json');

  function openPicker(models, saved, locale) {
    const ticket = randomBytes(24).toString('base64url');
    while (panels.size >= 8) panels.delete(panels.keys().next().value);
    panels.set(ticket, { models, expires: Date.now() + 30 * 60 * 1000 });
    return reply(locale === 'en' ? 'Choose your default image model.' : '请选择默认绘图模型。', {
      models: models.map(({ id, name, published, supportsEdit, supportsGenerate }) =>
        ({ id, name, published, supportsEdit, supportsGenerate })),
      ticket, locale, ...preference(models, saved),
    });
  }

  async function saveDefault(args) {
    const panel = panels.get(args.ticket);
    if (!panel || panel.expires <= Date.now()) return failure('expired', '请重新打开图片模型选择器。 Reopen the image model picker.');
    if (args.model !== '' && !panel.models.some(m => m.id === args.model)) return failure('model', 'Unknown image model.');
    const saved = args.model === '' ? {} : { id: args.model };
    await atomicJson(file, saved);
    return reply('ZenMux', preference(panel.models, saved));
  }

  async function submit(args, catalog, saved, en, requestId) {
    const resolved = resolveInput(args, catalog, saved);
    if (!resolved) return failure('invalid', en
      ? 'Check the prompt, model and settings. Use list_models to check capabilities.'
      : '请检查画面描述、模型和参数。可查询模型列表确认支持的尺寸和编辑能力。');
    const { models, input } = resolved;
    const requestKey = requestId && createHash('sha256').update(JSON.stringify([
      env.ZENMUX_API_BASE_URL, requestId, models.map(m => m.id), input, args.images,
    ])).digest('base64url').slice(0, 32);
    if (inFlight >= 3) return failure('busy', en ? 'Other requests are still running.' : '已有任务正在生成，请稍候。');
    if (args.images?.length) input.reference = await readReference(args.images[0]);
    const { worker, id } = await launchWorker(env, { models, input, en, requestKey });
    inFlight++;
    worker.once('exit', () => { inFlight--; });
    return resultFor(env, id, en);
  }

  async function call(name, args = {}, meta = {}) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return failure('invalid', 'Invalid arguments.');
    const en = args.locale === 'en';
    const login = () => failure('login', en ? 'Send “Connect ZenMux” to sign in.' : '请在聊天里发送「连接 ZenMux」完成授权。');
    try {
      if (!(await oauthStatus(env)).signedIn) return login();
      if (name === 'zenmux_image_default') return await saveDefault(args);
      if (name === 'zenmux_image_status') return await resultFor(env, args.task_id, en);
      await cleanImageJobs(env);
      const models = await loadImageCatalog(env);
      const saved = await readOptional(file);
      if (name === 'zenmux_choose_image_model') return openPicker(models, saved, args.locale);
      if (name !== 'zenmux_imagegen') return failure('invalid', 'Unknown tool.');
      if (args.list_models === true) {
        const info = { ...preference(models, saved), models };
        return reply(JSON.stringify(info), info);
      }
      const requestId = args.request_id || meta?.['workbuddy.ai/messageId'] || meta?.['workbuddy.ai/requestId'];
      return await submit(args, models, saved, en, requestId);
    } catch (error) {
      if (error?.code === 'AUTH_REQUIRED') return login();
      if (error?.code === 'INVALID_IMAGE') return failure('reference', en
        ? 'Provide a local PNG, JPEG or WebP file up to 8 MiB.' : '请提供不超过 8 MiB 的本地 PNG、JPEG 或 WebP 图片。');
      return failure('unavailable', en ? 'ZenMux is unavailable. Check usage before retrying.' : 'ZenMux 暂时不可用，请先核对用量再重试。');
    }
  }

  return { call };
}
