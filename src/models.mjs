import { homedir } from 'node:os';
import { join } from 'node:path';
import { atomicJson, readOptional } from './storage.mjs';

const vendor = 'zenmux-workbuddy-oauth';
export const modelPrefix = 'zenmux-oauth/';

function modelsPath(env) {
  return env.ZENMUX_WORKBUDDY_MODELS_PATH || join(homedir(), '.workbuddy', 'models.json');
}

// Older gateways removed gateway.json on exit. A managed model can still
// provide the original loopback address and local key after a reboot.
export async function savedModelGateway(env) {
  const doc = await readOptional(modelsPath(env));
  const rows = Array.isArray(doc) ? doc : doc?.models;
  const managed = rows?.find(row => row?.vendor === vendor);
  const suffix = '/v1/responses';
  if (!managed?.url?.endsWith(suffix)) return null;
  return { origin: managed.url.slice(0, -suffix.length), key: managed.apiKey };
}

// A port conflict only changes the local connection. Never rebuild the
// model list from a possibly unavailable or outdated catalog during recovery.
export async function repointModels(env, previous, gateway) {
  const path = modelsPath(env);
  const doc = await readOptional(path);
  if (doc === null) return;
  const rows = Array.isArray(doc) ? doc : doc.models;
  if (!Array.isArray(rows)) throw new Error('Unrecognized WorkBuddy model configuration.');
  const managed = rows.filter(row => row?.vendor === vendor);
  if (!managed.length) return;
  for (const row of managed) {
    if (row.url !== previous.origin + '/v1/responses' || row.apiKey !== previous.key) {
      throw new Error('WorkBuddy gateway configuration changed during recovery.');
    }
    row.url = gateway.origin + '/v1/responses';
    row.apiKey = gateway.key;
  }
  await atomicJson(path, doc);
}

export async function configureModels(env, gateway, selection = []) {
  const path = modelsPath(env);
  const current = await readOptional(path);
  if (current === null && !gateway) return;
  const doc = current ?? [];
  if (!Array.isArray(doc) && (!doc || !Array.isArray(doc.models))) {
    throw new Error('Unrecognized WorkBuddy model configuration.');
  }
  const rows = Array.isArray(doc) ? doc : doc.models;
  const owned = new Set(rows.filter(row => row?.vendor === vendor).map(row => row.id));
  const entries = rows.filter(row => row?.vendor !== vendor);
  const additions = gateway ? selection.map(model => ({
    id: modelPrefix + model.id, name: 'ZenMux · ' + model.name, vendor,
    api: 'openai-responses', url: gateway.origin + '/v1/responses', apiKey: gateway.key,
    useCustomProtocol: false, supportsImages: model.supportsImages,
    supportsReasoning: model.supportsReasoning, supportsToolCall: true,
  })) : [];
  const otherIds = new Set(entries.map(model => model?.id));
  if (additions.some(model => otherIds.has(model.id))) {
    throw new Error('WorkBuddy already has a model with one of the ZenMux OAuth model IDs.');
  }
  entries.push(...additions);
  if (!gateway && !owned.size) return;
  if (Array.isArray(doc)) return atomicJson(path, entries);
  const updated = { ...doc, models: entries };
  if (Array.isArray(doc.availableModels)) {
    updated.availableModels = [...new Set([
      ...doc.availableModels.filter(id => !owned.has(id)),
      ...additions.map(model => model.id),
    ])];
  }
  await atomicJson(path, updated);
}
