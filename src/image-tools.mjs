import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fork } from 'node:child_process';
import { loadImageCatalog } from './image-catalog.mjs';
import { cleanImageJobs, expireImageJob } from './image-results.mjs';
import { oauthStatus } from './oauth.mjs';
import { atomicJson, readOptional, stateDirectory } from './storage.mjs';

export const imageResource = {
  uri: 'ui://zenmux-workbuddy/image',
  name: 'ZenMux Image Studio',
  mimeType: 'text/html;profile=mcp-app',
};

const ticket = { type: 'string', minLength: 32, maxLength: 32 };
const prompt = { type: 'string', maxLength: 32000 };
const modelId = { type: 'string', minLength: 1, maxLength: 256 };
const appOnly = { ui: { visibility: ['app'] } };
const referenceSize = 8 * 1024 * 1024;
const maxEncodedLength = Math.ceil(referenceSize / 3) * 4;
const panelLifetime = 30 * 60 * 1000;
const randomId = () => randomBytes(24).toString('base64url');

export const imageTools = [
  {
    name: 'zenmux_image_studio',
    title: 'ZenMux Image Studio',
    description: 'Open the ZenMux drawing, editing and image comparison card. Only the user can submit from the card. 打开 ZenMux 绘图卡片，支持文生图、参考图编辑和多模型对比。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { locale: { type: 'string', enum: ['zh', 'en'] }, prompt, modelId },
    },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: imageResource.uri } },
  },
  {
    name: 'zenmux_image_default',
    description: 'Save a default model for ZenMux image generation.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { ticket, model: modelId }, required: ['ticket', 'model'],
    },
    _meta: appOnly,
  },
  {
    name: 'zenmux_image_generate',
    description: 'Generate images from the submitted prompt and optional reference using the selected models.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      required: ['ticket', 'requestId', 'prompt', 'models'],
      properties: {
        ticket, prompt,
        requestId: { type: 'string', minLength: 1, maxLength: 100 },
        models: {
          type: 'array', minItems: 1, maxItems: 3,
          items: {
            type: 'object', additionalProperties: false,
            properties: {
              id: modelId, count: { type: 'integer', minimum: 1, maximum: 4 },
              size: { type: 'string' }, quality: { type: 'string' }, aspectRatio: { type: 'string' },
            },
            required: ['id', 'count'],
          },
        },
        reference: {
          type: 'object', additionalProperties: false,
          properties: {
            mimeType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp'] },
            data: { type: 'string', maxLength: maxEncodedLength },
          },
          required: ['mimeType', 'data'],
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    _meta: appOnly,
  },
];

function reply(text, structuredContent, isError = false) {
  return { content: [{ type: 'text', text }], structuredContent, isError };
}

function validateRequest(args, panel) {
  const { models, reference, prompt, requestId } = args;
  if (typeof requestId !== 'string' || !requestId || requestId.length > 100 ||
      typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32000 ||
      !Array.isArray(models) || !models.length || models.length > 3) return false;
  if (reference !== undefined && (!reference || typeof reference.data !== 'string' ||
      !reference.data || reference.data.length > maxEncodedLength ||
      !['image/png', 'image/jpeg', 'image/webp'].includes(reference.mimeType))) return false;
  const ids = new Set();
  let total = 0;
  for (const choice of models) {
    const model = panel.models.get(choice?.id);
    if (!model || ids.has(model.id) || !Number.isInteger(choice.count) || choice.count < 1) return false;
    if (reference ? !model.supportsEdit : model.supportsGenerate === false) return false;
    for (const [input, options] of [['size', 'sizes'], ['quality', 'qualities'], ['aspectRatio', 'aspectRatios']]) {
      if (choice[input] && !model[options]?.includes(choice[input])) return false;
    }
    ids.add(model.id);
    total += choice.count;
  }
  return total <= 4;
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
    worker.once('message', ({ uri }) => {
      clearTimeout(timer);
      worker.off('exit', fail);
      worker.unref();
      worker.channel?.unref();
      resolve({ worker, uri });
    });
    worker.send(payload, error => { if (error) fail(); });
  });
}

// Keep image bytes out of the conversation and of the tool result saved by
// WorkBuddy. The card ticket lives in this session. Image handles expire on disk.
export function createImageStudio(env) {
  const panels = new Map();
  let inFlight = 0;
  const preference = join(stateDirectory(env), 'image-model.json');

  async function open(args) {
    const en = args.locale === 'en';
    await cleanImageJobs(env);
    const models = await loadImageCatalog(env);
    if (!models.length) throw new Error('Empty image catalog.');
    const byId = new Map(models.map(model => [model.id, model]));
    const saved = await readOptional(preference);
    const defaultModel = byId.has(saved?.id) ? saved.id : (models.find(model => model.supportsGenerate !== false) ?? models[0]).id;
    const ticket = randomId();
    for (const [id, panel] of panels) {
      if (panel.expires <= Date.now()) panels.delete(id);
    }
    while (panels.size >= 8) panels.delete(panels.keys().next().value);
    panels.set(ticket, {
      models: byId, expires: Date.now() + panelLifetime, en, requests: new Map(), busy: false,
    });
    const result = reply(en ? 'Choose your image settings, then click Generate.' : '请在绘图卡片里选择模型并点击「生成」。', {
      models: models.map(({ id, name, protocol, published, sizes, aspectRatios, qualities, supportsEdit, supportsGenerate }) =>
        ({ id, name, protocol, published, sizes, aspectRatios, qualities, supportsEdit, supportsGenerate })),
      ticket, defaultModel, locale: args.locale,
      prompt: typeof args.prompt === 'string' ? args.prompt.slice(0, 32000) : '',
      modelId: byId.has(args.modelId) ? args.modelId : defaultModel,
    });
    result._meta = { ui: { resourceUri: imageResource.uri } };
    return result;
  }

  async function start(panel, args) {
    const existing = panel.requests.get(args.requestId);
    if (existing) return reply('ZenMux', { jobUri: existing });
    if (panel.busy || inFlight >= 3) {
      return reply(panel.en ? 'A generation is in progress.' : '图片正在生成中，请稍候。', { error: 'busy' }, true);
    }
    if (!validateRequest(args, panel)) {
      return reply(panel.en ? 'Check the prompt, model options and image count.' : '请检查提示词、绘图参数和图片数量。', { error: 'invalid' }, true);
    }
    panel.busy = true;
    inFlight++;
    const release = () => {
      inFlight--;
      panel.busy = false;
    };
    try {
      const models = args.models.map(choice => panel.models.get(choice.id));
      const { worker, uri } = await launchWorker(env, { models, args, en: panel.en });
      panel.requests.set(args.requestId, uri);
      worker.once('exit', () => {
        release();
        expireImageJob(env, uri);
      });
      return reply('ZenMux', { jobUri: uri });
    } catch {
      release();
      return reply(panel.en ? 'Could not start Image Studio.' : '无法启动绘图任务。', { error: 'unavailable' }, true);
    }
  }

  async function call(name, args = {}) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return reply('Invalid arguments.', { error: 'invalid' }, true);
    const panel = panels.get(args.ticket);
    const en = panel?.en ?? (args.locale === 'en');
    if (name !== 'zenmux_image_studio' && (!panel || panel.expires <= Date.now())) {
      return reply('请重新打开 ZenMux 绘图卡片。 Reopen ZenMux Image Studio.', { error: 'expired' }, true);
    }
    try {
      if (!(await oauthStatus(env)).signedIn) {
        return reply(en ? 'Send “Connect ZenMux” to sign in.' : '请在聊天里发送「连接 ZenMux」完成授权。', { error: 'login' }, true);
      }
      if (name === 'zenmux_image_studio') return await open(args);
      if (name === 'zenmux_image_generate') return await start(panel, args);
      if (name === 'zenmux_image_default' && panel.models.has(args.model)) {
        await atomicJson(preference, { id: args.model });
        return reply(en ? 'Default image model saved.' : '已保存默认绘图模型。', { defaultModel: args.model });
      }
      return reply(en ? 'Unknown image model.' : '找不到该绘图模型。', { error: 'model' }, true);
    } catch (error) {
      if (error?.code === 'AUTH_REQUIRED') {
        return reply(en ? 'Reconnect ZenMux to load image models.' : '请重新连接 ZenMux，再打开绘图卡片。', { error: 'login' }, true);
      }
      return reply(en ? 'Could not open the image catalog or save preferences.' : '加载图片模型或保存偏好失败。', { error: 'unavailable' }, true);
    }
  }

  return { call };
}
