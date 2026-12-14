import { apiBaseUrl } from './gateway.mjs';
import { getAccessToken } from './oauth.mjs';
import { createOAuthTransport } from './oauth-network.mjs';

export class ImageApiError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = 'ImageApiError';
    this.code = code;
    this.status = status;
  }
}

export const imageModelId = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/i;

export function vertexBaseUrl(env) {
  const base = apiBaseUrl(env);
  return base.endsWith('/v1') ? base.slice(0, -3) + '/vertex-ai' : base + '/vertex-ai';
}

function values(field) {
  const items = typeof field === 'string' ? field.split(',') : field;
  if (!Array.isArray(items)) return [];
  return [...new Set(items.filter(item => typeof item === 'string').map(item => item.trim()).filter(Boolean))];
}

function apiInfo(raw) {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

function vertexProtocol(row, meta, info) {
  const methods = [
    ...values(row.supportedGenerationMethods), ...values(row.suitable_api),
    ...values(meta?.suitable_api), ...values(info.image), ...values(info.imagen),
  ];
  if (methods.includes('gemini') || methods.includes('generateContent')) return 'gemini';
  if (methods.some(value => ['imagen', 'generateImages', 'generateImage', 'predict'].includes(value))) return 'imagen';
  return null;
}

export function imageCatalog(openai, vertex, metadata) {
  const bySlug = new Map(metadata.filter(row => row?.slug).map(row => [row.slug, row]));
  const result = new Map();
  function add(row, isVertex) {
    const id = isVertex ? row?.name : row?.id;
    if (typeof id !== 'string' || !imageModelId.test(id) || result.has(id)) return;
    const meta = bySlug.get(id);
    const outputs = values(row.outputModalities ?? row.output_modalities ?? meta?.output_modalities);
    if (!outputs.some(item => item.toLowerCase() === 'image')) return;
    const info = apiInfo(meta?.api_info);
    const protocol = isVertex ? vertexProtocol(row, meta, info) : 'images';
    if (!protocol) return;

    const modes = values(info.imageStudio?.supportedModes);
    const methods = values(info[protocol] || info.image);
    if (modes.length && !modes.includes('generation') && !modes.includes('editing')) return;
    const inputs = values(row.inputModalities ?? row.input_modalities ?? meta?.input_modalities);
    const editMethod = protocol === 'gemini' || !methods.length || methods.includes('editImage');
    const supportsEdit = inputs.some(item => item.toLowerCase() === 'image') &&
      (modes.length ? modes.includes('editing') : editMethod);
    const supportsGenerate = modes.length ? modes.includes('generation') :
      !methods.length || methods.some(item => item.startsWith('generate'));
    if (!supportsEdit && !supportsGenerate) return;

    const displayName = row.displayName || row.display_name || meta?.name;
    const published = row.publish_time || meta?.publish_time;
    const sizes = values(info.imageSizes);
    const qualities = values(info.qualities);
    const gptImage = protocol === 'images' && id.startsWith('openai/gpt-image');
    result.set(id, {
      id, name: typeof displayName === 'string' ? displayName : id,
      protocol, supportsEdit, supportsGenerate,
      published: typeof published === 'string' ? published : '',
      created: Number(row.created) || 0,
      sizes: gptImage && !info.imageSizes ? ['auto', '1024x1024', '1536x1024', '1024x1536'] : sizes,
      qualities: gptImage && !info.qualities ? ['auto', 'low', 'medium', 'high'] : qualities,
      aspectRatios: protocol === 'images' ? [] : values(info.aspectRatios),
    });
  }
  // Only the two API catalogs establish availability. The Portal enriches
  // those rows. Prefer Images for models advertised on both APIs.
  for (const row of openai) add(row, false);
  for (const row of vertex) add(row, true);
  return [...result.values()].sort((left, right) =>
    right.published.localeCompare(left.published) || right.created - left.created || left.id.localeCompare(right.id));
}

export async function imageToken(env, options) {
  try {
    const token = await (options.getAccessToken || getAccessToken)(env);
    if (token?.accessToken) return token.accessToken;
  } catch { /* Never forward OAuth or proxy errors to the widget. */ }
  throw new ImageApiError('AUTH_REQUIRED', 'Connect ZenMux before using image generation.', 401);
}

export async function loadImageCatalog(env = process.env, options = {}) {
  const base = apiBaseUrl(env);
  const portal = env.ZENMUX_WORKBUDDY_IMAGE_CATALOG_URL || 'https://zenmux.ai/api/frontend/model/available/list';
  const token = await imageToken(env, options);
  const transport = options.fetch ? null : createOAuthTransport(env);
  const fetchImpl = options.fetch || transport.fetch;
  const headers = { authorization: 'Bearer ' + token, 'X-Title': 'workbuddy' };
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 10000);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  async function read(url, key, requestHeaders) {
    const response = await fetchImpl(url, { headers: requestHeaders, redirect: 'error', signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ImageApiError('HTTP_ERROR', 'Model discovery failed.', response.status);
    }
    const rows = (await response.json())?.[key];
    if (!Array.isArray(rows)) throw new Error('Invalid model catalog.');
    return rows;
  }
  try {
    const results = await Promise.allSettled([
      read(base + '/models', 'data', headers),
      read(vertexBaseUrl(env) + '/v1beta/models', 'models', headers),
      read(portal, 'data', {}),
    ]);
    if (options.signal?.aborted) throw new ImageApiError('CANCELLED', 'Model discovery was cancelled.');
    const [openai, vertex, metadata] = results.map(result => result.status === 'fulfilled' ? result.value : []);
    const models = imageCatalog(openai, vertex, metadata);
    if (models.length) return models;
    if (results.slice(0, 2).some(result => result.reason?.status === 401)) {
      throw new ImageApiError('AUTH_REQUIRED', 'Reconnect ZenMux to load image models.', 401);
    }
    throw new ImageApiError('CATALOG_UNAVAILABLE', 'No supported image models are available. Refresh the catalog to try again.');
  } finally {
    await transport?.close();
  }
}
