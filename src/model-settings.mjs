import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { loadCatalog, maxSelected, selectedModels } from './catalog.mjs';
import { configureModels } from './models.mjs';
import { locked, oauthConfig } from './oauth.mjs';
import { atomicJson, readOptional, stateDirectory } from './storage.mjs';

const escape = value => String(value).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);

function render(models, selected, nonce) {
  const active = new Set(selected.map(model => model.id));
  const choices = models.map(model =>
    `<label><input type="checkbox" name="model" value="${escape(model.id)}"${active.has(model.id) ? ' checked' : ''}><span><strong>${escape(model.name)}</strong><small>${escape(model.id)}</small></span><time>${escape(model.published)}</time></label>`).join('');
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ZenMux 模型设置</title>
<style nonce="${nonce}">
body{font:16px system-ui,sans-serif;color:#202124;background:#f6f6f8;margin:0} main{max-width:720px;margin:40px auto;padding:24px;background:white;border-radius:16px} h1{margin:0 0 8px} p,small,time{color:#565a63} small{display:block;margin-top:4px} input[type=search]{box-sizing:border-box;width:100%;padding:12px;font:inherit;margin:10px 0;border:1px solid #bbb;border-radius:8px} .list{max-height:53vh;overflow:auto} label{display:grid;grid-template-columns:24px 1fr auto;gap:8px;padding:12px;border-bottom:1px solid #eee;align-items:center} label[hidden]{display:none} button{font:inherit;padding:9px 18px;border:0;border-radius:8px;background:#1a1a1a;color:white;cursor:pointer} footer{margin-top:16px;display:flex;align-items:center;justify-content:space-between;gap:10px} time{font-size:13px}@media(max-width:600px){main{margin:0;border-radius:0}}
</style>
<main><h1>ZenMux 模型设置</h1><p>选择要加入 WorkBuddy 的 Responses 模型，最多 ${maxSelected} 个。你之前手动配置的模型会保留。</p>
<input id="search" type="search" placeholder="搜索模型名称或 ID" aria-label="搜索模型">
<form method="post"><div class="list">${choices}</div><footer><span id="count" aria-live="polite"></span><button>保存到 WorkBuddy</button></footer></form></main>
<script nonce="${nonce}">const f=document.querySelector('form'),s=document.querySelector('#search'),c=document.querySelector('#count'),rows=[...f.querySelectorAll('label')];function count(){const n=f.querySelectorAll(':checked').length;c.textContent='已选 '+n+' 个';f.querySelector('button').disabled=n>${maxSelected}}s.oninput=()=>{const q=s.value.toLowerCase().trim();for(const row of rows)row.hidden=!row.textContent.toLowerCase().includes(q)};f.onchange=count;count();</script></html>`;
}

export async function startModelSettings(env, getGateway, announce) {
  const record = await getGateway();
  if (!record) throw new Error('请先连接 ZenMux。');
  const catalog = await loadCatalog(env, { fallback: false });
  const path = join(stateDirectory(env), 'models-selection.json');
  const initial = await readOptional(path);
  const ticket = randomBytes(24).toString('base64url');
  const nonce = randomBytes(16).toString('base64url');
  let origin;
  let saving = false;
  const server = createServer(async (req, res) => {
    function send(status, content, type = 'text/plain') {
      res.writeHead(status, {
        'content-type': type + '; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'`,
      }).end(content);
    }
    if (req.headers.host !== new URL(origin).host ||
        req.url !== '/models/' + ticket ||
        req.headers['sec-fetch-site'] === 'cross-site') {
      send(404, '页面不存在或链接已过期。');
      return;
    }
    if (req.method === 'GET') {
      send(200, render(catalog, selectedModels(catalog, initial?.ids), nonce), 'text/html');
      return;
    }
    if (req.method !== 'POST' || req.headers.origin !== origin ||
        !req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {
      send(403, '请求来源无效。');
      return;
    }
    if (saving) { send(409, '正在保存，请稍候。'); return; }
    saving = true;
    try {
      let body = '';
      for await (const chunk of req) {
        body += chunk.toString('utf8');
        if (body.length > 8192) { send(413, '请求过长。'); return; }
      }
      const ids = [...new Set(new URLSearchParams(body).getAll('model'))];
      const selected = selectedModels(catalog, ids);
      if (ids.length > maxSelected || ids.length !== selected.length) {
        send(400, '选择的模型无效或数量超过上限。');
        return;
      }
      await locked(oauthConfig(env), async () => {
        const live = await getGateway();
        if (!live || live.key !== record.key || live.origin !== record.origin) {
          throw new Error('网关已变更，请重新打开设置页。');
        }
        await configureModels(env, live, selected);
        await atomicJson(path, { ids });
      }, 'lifecycle.lock');
      send(200, '已保存。请重新打开 WorkBuddy 的模型选择器。');
      setImmediate(() => server.close());
    } catch {
      send(500, '保存未完成。请检查 WorkBuddy 模型配置，或重新打开设置页后重试。');
    } finally { saving = false; }
  });
  server.requestTimeout = 10000;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    origin = 'http://127.0.0.1:' + server.address().port;
    const timer = setTimeout(() => { server.close(); server.closeAllConnections(); }, 600000);
    timer.unref();
    server.once('close', () => clearTimeout(timer));
    await announce(origin + '/models/' + ticket);
  } catch (error) {
    server.close();
    throw error;
  }
}
