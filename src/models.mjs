import { homedir } from 'node:os';
import { join } from 'node:path';
import { atomicJson, readOptional } from './storage.mjs';

const vendor = 'zenmux-workbuddy-oauth';
export const modelPrefix = 'zenmux-oauth/';

export async function configureModels(env, gateway, selection = []) {
  const path = env.ZENMUX_WORKBUDDY_MODELS_PATH || join(homedir(), '.workbuddy', 'models.json');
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
