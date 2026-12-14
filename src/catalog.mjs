import { join } from 'node:path';
import { getAccessToken } from './oauth.mjs';
import { createOAuthTransport } from './oauth-network.mjs';
import { atomicJson, readOptional, stateDirectory } from './storage.mjs';

const defaultCount = 3;
export const maxSelected = 12;
const slugPattern = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/i;

function list(value) {
  return Array.isArray(value) ? value : typeof value === 'string' ? value.split(',').map(item => item.trim()) : [];
}

export function responsesCatalog(rows, metadata) {
  const protocols = new Map(metadata.filter(row => row && typeof row.slug === 'string').map(row => [row.slug, row]));
  const result = new Map();
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !slugPattern.test(row.id)) continue;
    const info = protocols.get(row.id);
    const wire = [...list(row.suitable_api), ...list(row.protocols), ...list(info?.suitable_api)];
    if (!wire.some(value => ['responses', 'openai-responses'].includes(value))) continue;
    const outputs = list(row.output_modalities ?? info?.output_modalities);
    if (!outputs.includes('text')) continue;
    result.set(row.id, {
      id: row.id,
      name: row.display_name || info?.name || row.id,
      published: row.publish_time || info?.publish_time || '',
      created: Number(row.created) || 0,
      supportsImages: list(row.input_modalities ?? info?.input_modalities).includes('image'),
      supportsReasoning: row.capabilities?.reasoning === true || Number(info?.supports_reasoning) > 0,
    });
  }
  return [...result.values()].sort((a, b) =>
    b.published.localeCompare(a.published) || b.created - a.created || a.id.localeCompare(b.id));
}

export async function loadCatalog(env = process.env, options = {}) {
  const modelsUrl = (env.ZENMUX_API_BASE_URL || 'https://zenmux.ai/api/v1').replace(/\/+$/, '') + '/models';
  const protocolUrl = env.ZENMUX_WORKBUDDY_PROTOCOL_CATALOG_URL ||
    'https://zenmux.ai/api/frontend/model/listByFilter?supported_protocol=responses';
  const inference = new URL(modelsUrl);
  if (inference.username || inference.password || inference.search || inference.hash ||
      (inference.protocol !== 'https:' && !(inference.protocol === 'http:' && inference.hostname === '127.0.0.1'))) {
    throw new Error('Invalid inference API URL.');
  }
  const cacheFile = join(stateDirectory(env), 'catalog.json');
  const source = JSON.stringify([modelsUrl, protocolUrl]);
  const transport = createOAuthTransport(env);
  async function get(url, headers = {}) {
    const r = await transport.fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!r.ok) { await r.body?.cancel(); throw new Error('Model catalog HTTP ' + r.status); }
    const data = (await r.json()).data;
    if (!Array.isArray(data)) throw new Error('Invalid ZenMux model catalog.');
    return data;
  }
  try {
    const token = await getAccessToken(env);
    const [rows, metadata] = await Promise.all([
      get(modelsUrl, { authorization: 'Bearer ' + token.accessToken, 'X-Title': 'workbuddy' }),
      get(protocolUrl),
    ]);
    const models = responsesCatalog(rows, metadata);
    if (!models.length) throw new Error('No text models with Responses support were found.');
    await atomicJson(cacheFile, { source, models });
    return models;
  } catch (error) {
    if (options.fallback === false) throw error;
    const saved = await readOptional(cacheFile);
    if (saved?.source === source && Array.isArray(saved.models) && saved.models.length) return saved.models;
    throw error;
  } finally { await transport.close(); }
}

export function selectedModels(catalog, ids) {
  if (ids === undefined) return catalog.slice(0, defaultCount);
  const byId = new Map(catalog.map(model => [model.id, model]));
  return [...new Set(ids)].filter(id => byId.has(id)).map(id => byId.get(id));
}
