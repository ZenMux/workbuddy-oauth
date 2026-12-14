import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { maxSelected } from './catalog.mjs';
import { loadSelection, saveSelection } from './model-selection.mjs';

const escape = value => String(value).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);

function render(models, selected, nonce, csrf) {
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
<form method="post"><input type="hidden" name="csrf" value="${csrf}"><div class="list">${choices}</div><footer><span id="count" aria-live="polite"></span><button>保存到 WorkBuddy</button></footer></form><p id="result" role="status"></p></main>
<script nonce="${nonce}">
const form = document.querySelector('form');
const search = document.querySelector('#search');
const count = document.querySelector('#count');
const result = document.querySelector('#result');
const button = form.querySelector('button');
const rows = [...form.querySelectorAll('label')];
let saving = false;
function update() {
  const selected = form.querySelectorAll(':checked').length;
  count.textContent = '已选 ' + selected + ' 个';
  button.disabled = saving || selected > ${maxSelected};
}
search.oninput = () => {
  const query = search.value.toLowerCase().trim();
  for (const row of rows) row.hidden = !row.textContent.toLowerCase().includes(query);
};
form.onchange = update;
form.onsubmit = async event => {
  event.preventDefault();
  if (button.disabled) return;
  saving = true;
  update();
  result.textContent = '正在保存…';
  try {
    const response = await fetch(location.pathname, {
      method: 'POST', body: new URLSearchParams(new FormData(form)),
      credentials: 'omit',
    });
    result.textContent = await response.text();
  } catch {
    result.textContent = '没有确认保存成功。请检查连接或重新打开模型设置。';
  } finally {
    saving = false;
    update();
  }
};
update();
</script></html>`;
}

export async function startModelSettings(env, getGateway, announce) {
  const selection = await loadSelection(env, getGateway);
  const { models } = selection;
  const ticket = randomBytes(24).toString('base64url');
  const nonce = randomBytes(16).toString('base64url');
  const csrf = randomBytes(32).toString('base64url');
  let origin;
  let saving = false;
  const server = createServer(async (req, res) => {
    function send(status, content, type = 'text/plain') {
      res.writeHead(status, {
        'content-type': type + '; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src ${origin}; form-action ${origin}; frame-ancestors 'none'`,
      }).end(content);
    }
    if (req.headers.host !== new URL(origin).host ||
        req.url !== '/models/' + ticket) {
      send(404, '页面不存在或链接已过期。');
      return;
    }
    if (req.method === 'GET') {
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        send(403, '请在这个设备的浏览器中直接打开设置链接。');
        return;
      }
      send(200, render(models, selection.selected, nonce, csrf), 'text/html');
      return;
    }
    const requestOrigin = req.headers.origin;
    const opaqueOrigin = requestOrigin === 'null' || requestOrigin === undefined;
    if (req.method !== 'POST' || (!opaqueOrigin && requestOrigin !== origin) ||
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
      const form = new URLSearchParams(body);
      // An embedded WebView can submit from an opaque origin. Require the
      // separate token rendered by this exact settings page before accepting it.
      if (form.getAll('csrf').length !== 1 || form.get('csrf') !== csrf) {
        send(403, '设置表单已失效，请重新打开页面再保存。');
        return;
      }
      if (requestOrigin === 'null') res.setHeader('access-control-allow-origin', 'null');
      const ids = [...new Set(form.getAll('model'))];
      selection.selected = await saveSelection(env, selection, ids, getGateway);
      selection.previous = ids;
      send(200, '已保存 ' + ids.length + ' 个模型。请重新打开 WorkBuddy 的模型选择器。');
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
