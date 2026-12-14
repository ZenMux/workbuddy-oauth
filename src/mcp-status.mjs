import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createImageStudio, imageResource, imageTools } from './image-tools.mjs';
import { readImageResource } from './image-results.mjs';
import { maxSelected, selectedModels } from './catalog.mjs';
import { liveGateway, loadSelection, saveSelection } from './model-selection.mjs';
import { readOptional, stateDirectory } from './storage.mjs';

const emptyInput = { type: 'object', additionalProperties: false };
const resourceUri = 'ui://zenmux-workbuddy/models';
const mimeType = 'text/html;profile=mcp-app';
const resource = { uri: resourceUri, name: 'ZenMux 模型设置', mimeType };
const studio = createImageStudio(process.env);
const widgets = new Map([
  [resource.uri, {
    resource,
    file: process.env.ZENMUX_WORKBUDDY_WIDGET_PATH || new URL('../models-widget.html', import.meta.url),
  }],
  [imageResource.uri, {
    resource: imageResource,
    file: process.env.ZENMUX_WORKBUDDY_IMAGE_WIDGET_PATH || new URL('../image-widget.html', import.meta.url),
  }],
]);
const statusTool = {
  name: 'zenmux_connection_status',
  description: 'Check whether ZenMux OAuth and the local model gateway are ready.',
  inputSchema: emptyInput,
  annotations: { readOnlyHint: true },
};
const modelsTool = {
  name: 'zenmux_choose_models',
  title: 'ZenMux Model Settings',
  description: '选择 ZenMux 模型。Open the interactive Responses model picker in WorkBuddy and let the user choose models.',
  inputSchema: {
    type: 'object',
    properties: { locale: { type: 'string', enum: ['zh', 'en'], description: 'Language requested for the model picker' } },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
  _meta: { ui: { resourceUri } },
};
const saveTool = {
  name: 'zenmux_save_models',
  description: 'Apply a selection explicitly saved in the ZenMux model picker.',
  inputSchema: {
    type: 'object',
    properties: {
      ticket: { type: 'string' },
      useDefaults: { type: 'boolean' },
      ids: { type: 'array', maxItems: maxSelected, uniqueItems: true, items: { type: 'string' } },
    },
    required: ['ticket', 'ids'], additionalProperties: false,
  },
  _meta: { ui: { visibility: ['app'], resourceUri } },
};

const tools = [statusTool, modelsTool, saveTool, ...imageTools];

async function readResource(uri) {
  const widget = widgets.get(uri);
  if (!widget) return readImageResource(process.env, uri);
  const text = await readFile(widget.file, 'utf8');
  return { ...widget.resource, text, _meta: { ui: { prefersBorder: true } } };
}

async function connected() {
  try {
    const credentials = await readOptional(join(stateDirectory(), 'credentials.json'));
    if (!credentials || credentials.refresh_state || !credentials.refresh_token ||
        credentials.client_id !== process.env.ZENMUX_WORKBUDDY_CLIENT_ID) return false;
    return !!await liveGateway(process.env);
  } catch { return false; }
}

const panels = new Map();
function openPanel(snapshot) {
  for (const [ticket, panel] of panels) {
    if (panel.expires <= Date.now()) panels.delete(ticket);
  }
  while (panels.size >= 8) panels.delete(panels.keys().next().value);
  const ticket = randomBytes(24).toString('base64url');
  panels.set(ticket, { snapshot, expires: Date.now() + 600000 });
  return ticket;
}

function content(text, extra = {}) { return { content: [{ type: 'text', text }], ...extra }; }

async function callTool({ name, arguments: args } = {}) {
  if (imageTools.some(tool => tool.name === name)) return studio.call(name, args);
  if (name === statusTool.name) {
    return content(await connected()
      ? 'ZenMux connected. Select a ZenMux model for Responses.'
      : 'ZenMux disconnected. Connect ZenMux in WorkBuddy.');
  }
  if (name === modelsTool.name) {
    const snapshot = await loadSelection(process.env);
    const ticket = openPanel(snapshot);
    const locale = ['en', 'zh'].includes(args?.locale) ? args.locale : undefined;
    const prompt = locale === 'en' ? 'Select models in the ZenMux card and save.' : '在 ZenMux 模型设置卡片搜索、勾选并保存。';
    return content(prompt, {
      _meta: { ui: { resourceUri } },
      structuredContent: {
        locale,
        models: snapshot.models.map(({ id, name, published }) => ({ id, name, published })),
        selected: snapshot.selected.map(model => model.id),
        defaults: selectedModels(snapshot.models).map(model => model.id),
        auto: snapshot.previous === undefined,
        max: maxSelected, ticket,
      },
    });
  }
  const panel = panels.get(args?.ticket);
  if (!panel || panel.expires <= Date.now()) throw new Error('设置卡片已失效，请重新打开。');
  const { snapshot } = panel;
  if (args.useDefaults !== undefined && typeof args.useDefaults !== 'boolean') {
    throw new Error('Invalid selection mode.');
  }
  const selected = await saveSelection(process.env, snapshot, args.ids, { useDefaults: args.useDefaults });
  panels.delete(args.ticket);
  return content('已保存。请重新打开 WorkBuddy 的模型选择器。', {
    structuredContent: {
      saved: true, selected: selected.map(model => model.id),
      auto: snapshot.previous === undefined, ticket: openPanel(snapshot),
    },
  });
}

const protocols = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
function write(value) { process.stdout.write(JSON.stringify(value) + '\n'); }

async function handle(input) {
  let message;
  try { message = JSON.parse(input); }
  catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    write({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } });
    return;
  }
  if (!Object.hasOwn(message, 'id')) return;
  const base = { jsonrpc: '2.0', id: message.id };
  switch (message.method) {
    case 'initialize': {
      const requested = message.params?.protocolVersion;
      write({ ...base, result: {
        protocolVersion: protocols.has(requested) ? requested : '2025-03-26',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'zenmux-workbuddy', version: '0.0.7' },
      } });
      break;
    }
    case 'ping': write({ ...base, result: {} }); break;
    case 'tools/list': write({ ...base, result: { tools } }); break;
    case 'resources/list': write({ ...base, result: { resources: [resource, imageResource] } }); break;
    case 'resources/read':
      try {
        const result = await readResource(message.params?.uri);
        if (result) write({ ...base, result: { contents: [result] } });
        else write({ ...base, error: { code: -32002, message: 'Resource not found or expired' } });
      } catch {
        write({ ...base, error: { code: -32603, message: 'Unable to read the ZenMux resource' } });
      }
      break;
    case 'tools/call':
      if (!tools.some(tool => tool.name === message.params?.name)) {
        write({ ...base, error: { code: -32602, message: 'Unknown tool' } });
        break;
      }
      try { write({ ...base, result: await callTool(message.params) }); }
      catch {
        write({ ...base, result: content(
          message.params.name === modelsTool.name
            ? '未能打开模型卡片。请确认 ZenMux 已连接，或使用浏览器版设置。'
            : '没有保存。请重新打开模型卡片，核对模型选择后再试。',
          { isError: true },
        ) });
      }
      break;
    default: write({ ...base, error: { code: -32601, message: 'Method not found' } });
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (line.trim()) await handle(line);
}
