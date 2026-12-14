import { homedir } from 'node:os';
import { join } from 'node:path';
import { atomicJson, readOptional } from './storage.mjs';

const vendor = 'zenmux-workbuddy-oauth';
export const upstreamModel = 'openai/gpt-5';
export const model = 'zenmux-oauth/' + upstreamModel;

export async function configureModels(env, gateway) {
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
  if (gateway && entries.some(row => row?.id === model)) {
    throw new Error('WorkBuddy already has the ZenMux OAuth model ID. Remove or rename that entry before adding the ZenMux OAuth model.');
  }
  if (gateway) entries.push({
    id: model, name: 'ZenMux · GPT-5', vendor, api: 'openai-responses',
    url: gateway.origin + '/v1/responses', apiKey: gateway.key,
    useCustomProtocol: false, supportsToolCall: true,
  });
  if (!gateway && !owned.size) return;
  if (Array.isArray(doc)) return atomicJson(path, entries);
  const updated = { ...doc, models: entries };
  if (Array.isArray(doc.availableModels)) {
    updated.availableModels = doc.availableModels.filter(id => !owned.has(id));
    if (gateway && !updated.availableModels.includes(model)) updated.availableModels.push(model);
  }
  await atomicJson(path, updated);
}
