import { join } from 'node:path';
import { loadCatalog, maxSelected, selectedModels } from './catalog.mjs';
import { configureModels } from './models.mjs';
import { locked, oauthConfig } from './oauth.mjs';
import { atomicJson, readOptional, stateDirectory } from './storage.mjs';

function selectionPath(env) {
  return join(stateDirectory(env), 'models-selection.json');
}

export async function liveGateway(env) {
  const record = await readOptional(join(stateDirectory(env), 'gateway.json'));
  if (!record || !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(record.origin) ||
      !/^[A-Za-z0-9_-]{43}$/.test(record.key || '')) return null;
  try {
    const response = await fetch(record.origin + '/_workbuddy/health', {
      headers: { authorization: 'Bearer ' + record.key },
      signal: AbortSignal.timeout(1500),
      redirect: 'error',
    });
    return response.status === 204 ? record : null;
  } catch { return null; }
}

export async function loadSelection(env, getGateway = () => liveGateway(env)) {
  const gateway = await getGateway();
  if (!gateway) throw new Error('请先连接 ZenMux。');
  const models = await loadCatalog(env);
  const previous = (await readOptional(selectionPath(env)))?.ids;
  return { gateway, models, previous, selected: selectedModels(models, previous) };
}

export async function saveSelection(env, snapshot, ids, getGateway = () => liveGateway(env)) {
  if (!Array.isArray(ids) || ids.length > maxSelected ||
      ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) {
    throw new Error('模型选择无效。');
  }
  const selected = selectedModels(snapshot.models, ids);
  if (selected.length !== ids.length) throw new Error('所选模型不在当前 Responses 目录。');
  await locked(oauthConfig(env), async () => {
    const gateway = await getGateway();
    if (!gateway || gateway.key !== snapshot.gateway.key || gateway.origin !== snapshot.gateway.origin) {
      throw new Error('ZenMux 网关已变更，请重新打开模型设置。');
    }
    const path = selectionPath(env);
    const current = await readOptional(path);
    if (JSON.stringify(current?.ids) !== JSON.stringify(snapshot.previous)) {
      throw new Error('模型选择已在其他页面更新，请重新打开模型设置。');
    }
    await configureModels(env, gateway, selected);
    await atomicJson(path, { ids });
  }, 'lifecycle.lock');
  return selected;
}
