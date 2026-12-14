import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getAccessToken, expireAccessToken } from './oauth.mjs';
import { createOAuthTransport } from './oauth-network.mjs';
import { modelPrefix } from './models.mjs';

// Keep conversation IDs intact. A truncated ID or a list of duplicate
// headers could incorrectly group requests from unrelated conversations.
function sessionId(value) {
  if (typeof value !== 'string') return;
  const id = value.trim();
  if (id && id.length <= 128 && !id.includes(',') && /^[!-~]+$/.test(id)) return id;
}

function endpoint(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Invalid ZenMux API base URL.'); }
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))) || url.username || url.password || url.search || url.hash) throw new Error('ZenMux API base URL must use HTTPS (or loopback HTTP) without credentials or query parameters.');
  return url.href.replace(/\/+$/, '');
}

export const defaultApiBaseUrl = 'https://zenmux.ai/api/v1';

export function apiBaseUrl(env = process.env) {
  return endpoint(env.ZENMUX_API_BASE_URL || defaultApiBaseUrl);
}

// Fixed routes only: a caller cannot turn the OAuth-bearing gateway into a proxy
// to an arbitrary host. Protocol conversion remains on the ZenMux server.
export function gatewayRoutes(env = process.env) {
  const openai = apiBaseUrl(env);
  const anthropic = endpoint(env.ZENMUX_ANTHROPIC_BASE_URL || `${new URL(openai).origin}/api/anthropic`).replace(/\/v1$/, '');
  return new Map([
    ['GET /v1/models', `${openai}/models`],
    ...['/chat/completions', '/responses', '/responses/compact', '/images/generations', '/images/edits'].map(path => [`POST /v1${path}`, `${openai}${path}`]),
    ['GET /anthropic/v1/models', `${anthropic}/v1/models`],
    ...['/messages', '/messages/count_tokens'].map(path => [`POST /anthropic/v1${path}`, `${anthropic}/v1${path}`]),
  ]);
}

export async function startGateway(env = process.env, options = {}) {
  const routes = new Map([...gatewayRoutes(env)].filter(([route]) =>
    ['POST /v1/responses', 'POST /v1/chat/completions'].includes(route)));
  const key = options.key || randomBytes(32).toString('base64url');
  const transport = options.fetch ? null : createOAuthTransport(env);
  const fetchImpl = options.fetch || transport.fetch;
  const pending = new Set();
  const imageModels=new Set(options.imageModels||[]);
  const server = createServer(async (req, res) => {
    const abort = new AbortController();
    pending.add(abort);
    const disconnect = () => { if (!res.writableFinished) abort.abort(); };
    res.once('close', disconnect);
    req.once('aborted', () => abort.abort());
    const fail = (status, message) => {
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error: { message, type: 'zenmux_gateway_error' } }));
    };
    try {
      if (req.headers.origin || req.headers['sec-fetch-site'] === 'cross-site') { fail(403, 'Browser requests are not supported.'); return; }
      const supplied = Buffer.from(req.headers.authorization?.replace(/^Bearer /i, '') || req.headers['x-api-key'] || '');
      const expected = Buffer.from(key);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) { fail(401, 'Invalid local gateway key.'); return; }
      let url;
      try { url = new URL(req.url, 'http://127.0.0.1'); } catch { fail(400, 'Invalid request URL.'); return; }
      if (req.method === 'GET' && req.url === '/_workbuddy/health') {
        res.writeHead(204).end();
        return;
      }
      if (req.method === 'POST' && req.url === '/_workbuddy/stop') {
        res.writeHead(204).end();
        setImmediate(() => options.onStop?.());
        return;
      }
      // Reject absolute-form requests. Query strings (e.g. Anthropic beta) survive.
      const upstream = routes.get(`${req.method} ${url.pathname}`);
      if (!req.url.startsWith('/') || req.url.startsWith('//') || !upstream) { fail(404, 'Unsupported ZenMux API route.'); return; }
      const maxBodyBytes=options.maxBodyBytes||(url.pathname.startsWith('/v1/images/')?64:32)*1024*1024;
      if (Number(req.headers['content-length']) > maxBodyBytes) { fail(413, 'Request too large.'); return; }
      // Chat JSON and image multipart bodies retain their original bytes. Bound their raw bytes before
      // sending an authenticated upstream call; SSE responses remain streamed.
      const chunks = [];
      let bytes = 0;
      if (req.method === 'POST') {
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          bytes += chunk.length;
          if (bytes > maxBodyBytes) {
            req.resume(); fail(413, 'Request too large.'); return;
          }
          chunks.push(chunk);
        }
      }
      if(url.pathname==='/v1/chat/completions'&&imageModels.size){let model;try{model=JSON.parse(Buffer.concat(chunks).toString('utf8')).model;}catch{}if(imageModels.has(model)){fail(400,'This model uses /v1/images/generations or /v1/images/edits.');return;}}
      const headers = { 'X-Title': 'workbuddy' };
      const conversation = sessionId(req.headers['x-conversation-id']) ?? sessionId(req.headers['x-zenmux-session-id']);
      if (conversation) headers['x-zenmux-session-id'] = conversation;
      for (const name of ['content-type', 'accept', 'anthropic-version', 'anthropic-beta', 'openai-beta']) {
        if (typeof req.headers[name] === 'string') headers[name] = req.headers[name];
      }
      let request;
      try { request = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { fail(400, 'Invalid JSON request body.'); return; }
      if (!request || typeof request !== 'object' || Array.isArray(request)) {
        fail(400, 'Invalid model request.');
        return;
      }
      if (typeof request.model === 'string' && request.model.startsWith(modelPrefix)) {
        request.model = request.model.slice(modelPrefix.length);
      }
      const body = JSON.stringify(request);
      const token = await (options.getAccessToken || getAccessToken)(env);
      headers.authorization = `Bearer ${token.accessToken}`;
      const response = await fetchImpl(`${upstream}${url.search}`, {
        method: req.method, headers, body, ...(body ? { duplex: 'half' } : {}),
        redirect: 'error', signal: AbortSignal.any([abort.signal, AbortSignal.timeout(options.timeoutMs || 30 * 60 * 1000)]),
      });
      if(response.status===401)await (options.expireAccessToken||expireAccessToken)(env,token.accessToken).catch(()=>{});
      const responseHeaders = { 'cache-control': 'no-store' };
      // Undici decodes compressed bodies; do not forward content-encoding or
      // content-length. Never forward connection headers or upstream cookies.
      for (const name of ['content-type', 'retry-after', 'x-request-id', 'request-id']) {
        const value = response.headers.get(name);
        if (value) responseHeaders[name] = value;
      }
      res.writeHead(response.status, responseHeaders);
      if (response.body) await pipeline(Readable.fromWeb(response.body), res);
      else res.end();
    } catch (error) {
      if (!abort.signal.aborted) fail(error.status || 502, 'ZenMux request failed. Check connectivity and run zenmux login if authorization expired.');
    } finally { pending.delete(abort); res.off('close', disconnect); }
  });
  server.requestTimeout = options.timeoutMs || 30 * 60 * 1000;
  server.headersTimeout = 15000;
  try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(options.port || 0, '127.0.0.1', resolve); }); }
  catch (error) { await transport?.close(); throw error; }
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, key, openai: `${origin}/v1`, anthropic: `${origin}/anthropic`, async close() {
    for (const abort of pending) abort.abort();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await transport?.close();
  } };
}
