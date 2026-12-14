import { execFileSync } from 'node:child_process';
import { EnvHttpProxyAgent, Socks5ProxyAgent, fetch } from 'undici';

export function resolveOAuthProxy(env = process.env, options = {}) {
  const socksProxy = env.ZENMUX_WORKBUDDY_SOCKS_PROXY || '';
  if (socksProxy && !['socks5:', 'socks:'].includes(new URL(socksProxy).protocol)) {
    throw new Error('ZENMUX_WORKBUDDY_SOCKS_PROXY must be a SOCKS5 URL.');
  }
  let httpProxy = env.http_proxy ?? env.HTTP_PROXY ?? '';
  let httpsProxy = env.https_proxy ?? env.HTTPS_PROXY ?? '';
  if (!socksProxy && !httpProxy && !httpsProxy && (options.platform || process.platform) === 'darwin') {
    try {
      const output = (options.queryMacProxy || (() => execFileSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 1000 })))();
      const systemProxy = prefix => {
        if (!new RegExp(`^\\s*${prefix}Enable\\s*:\\s*1\\s*$`, 'm').test(output)) return '';
        const host = output.match(new RegExp(`^\\s*${prefix}Proxy\\s*:\\s*(\\S+)\\s*$`, 'm'))?.[1];
        const port = output.match(new RegExp(`^\\s*${prefix}Port\\s*:\\s*(\\d+)\\s*$`, 'm'))?.[1];
        if (!host || !port || Number(port) < 1 || Number(port) > 65535) return '';
        return `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`;
      };
      httpProxy = systemProxy('HTTP');
      httpsProxy = systemProxy('HTTPS') || httpProxy;
    } catch { /* No available system proxy: use a direct connection. */ }
  }
  for (const value of [httpProxy, httpsProxy].filter(Boolean)) {
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
    } catch { throw new Error('OAuth proxy must be an HTTP(S) URL. Set https_proxy to your proxy HTTP port.'); }
  }
  return {
    socksProxy,
    httpProxy,
    httpsProxy: httpsProxy || httpProxy,
    noProxy: [env.no_proxy ?? env.NO_PROXY ?? '', 'localhost', '127.0.0.1', '[::1]', '::1'].filter(Boolean).join(','),
  };
}

export function proxyStatus(env = process.env, options = {}) {
  const resolved = resolveOAuthProxy(env, options);
  const enabled = !!(resolved.socksProxy || resolved.httpProxy || resolved.httpsProxy);
  const explicit = !!(env.ZENMUX_WORKBUDDY_SOCKS_PROXY || env.http_proxy || env.HTTP_PROXY || env.https_proxy || env.HTTPS_PROXY);
  return { enabled, source: enabled ? explicit ? 'environment' : 'system' : 'direct', label: enabled ? explicit ? '已使用代理' : '跟随系统代理 · 已启用' : '直连 · 系统未启用 HTTP/HTTPS 代理' };
}

export function createOAuthTransport(env = process.env, options = {}) {
  const now = options.now || Date.now;
  let proxy = resolveOAuthProxy(env, options), signature = JSON.stringify(proxy), checkedAt = now();
  const create = options.dispatcherFactory || (config => config.socksProxy
    ? new Socks5ProxyAgent(config.socksProxy)
    : new EnvHttpProxyAgent(config));
  let dispatcher = create(proxy), closed = false;
  const retiring = [];
  return {
    fetch: (url, init) => {
      if (!closed && now() - checkedAt >= 2000) {
        checkedAt = now(); proxy = resolveOAuthProxy(env, options);
        const next = JSON.stringify(proxy);
        if (next !== signature) {
          const previous = dispatcher; dispatcher = create(proxy); signature = next;
          // Existing streamed responses finish on their old connection; new
          // requests follow the changed system proxy without restarting.
          retiring.push(previous.close().catch(() => {}));
        }
      }
      const hostname = new URL(url).hostname;
      const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
      return (options.fetchImpl || fetch)(url, {
        ...init, ...(proxy.socksProxy && loopback ? {} : { dispatcher }),
      });
    },
    close: async () => { closed = true; await Promise.all([...retiring, dispatcher.close()]); },
  };
}

export async function requestOAuthJson(url, body, fetchImpl, env = process.env) {
  const transport = fetchImpl ? null : createOAuthTransport(env);
  try {
    let response;
    try {
      response = await (fetchImpl || transport.fetch)(url, {
        method: 'POST',
        headers: { 'content-type': body instanceof URLSearchParams ? 'application/x-www-form-urlencoded' : 'application/json' },
        body: body instanceof URLSearchParams ? body : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      const code = error.cause?.code || error.code;
      const detail = typeof code === 'string' && /^[A-Z_0-9]+$/.test(code) ? ` (${code})` : '';
      const failure=new Error(`ZenMux OAuth network request failed${detail}. Check https_proxy / HTTPS_PROXY and network connectivity.`);
      failure.refreshOutcomeUnknown=!['ECONNREFUSED','ENOTFOUND','EAI_AGAIN','ENETUNREACH','EHOSTUNREACH'].includes(code);throw failure;
    }
    const text = await response.text();
    if (!response.ok) {const failure=new Error(`ZenMux OAuth request failed (HTTP ${response.status}). Run zenmux login if authorization expired.`);failure.status=response.status;try{const code=JSON.parse(text).error;if(['invalid_grant','invalid_token','invalid_client','unauthorized_client'].includes(code))failure.oauthCode=code;}catch{}failure.refreshOutcomeUnknown=response.status>=500;throw failure;}
    try { return text ? JSON.parse(text) : {}; }
    catch { throw new Error(`ZenMux OAuth returned invalid JSON (HTTP ${response.status}).`); }
  } finally { await transport?.close(); }
}
