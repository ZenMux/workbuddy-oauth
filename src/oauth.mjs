import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { isRemoteLogin } from './login-environment.mjs';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { mkdir, open, readFile, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { stateDirectory, atomicJson } from './storage.mjs';
import { sendOAuthCompletion } from './oauth-completion.mjs';
import { requestOAuthJson as request } from './oauth-network.mjs';

const scope = 'inference:invoke offline_access';
const random = () => randomBytes(32).toString('base64url');
async function optional(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return null; throw new Error('CLI OAuth state is unreadable.'); }
}
function parseOAuthOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) throw new Error('OAuth origin must use HTTPS (or loopback HTTP for tests).');
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw new Error('Expected an OAuth origin without a path or credentials.');
  return url.origin;
}
export function oauthConfig(env = process.env) {
  const origin = parseOAuthOrigin(env.ZENMUX_WORKBUDDY_OAUTH_ORIGIN || 'https://zenmux.ai');
  const browserOrigin = parseOAuthOrigin(env.ZENMUX_WORKBUDDY_OAUTH_BROWSER_ORIGIN || origin);
  // Both ZenMux API hosts use the same issuer. Route the back-channel
  // exchange and refresh only when this installation selects the alternate API.
  const alternate = origin === 'https://zenmux.ai' &&
    env.ZENMUX_API_BASE_URL?.replace(/\/+$/, '') === 'https://zenmux.dev/api/v1';
  const tokenUrl = (alternate ? 'https://zenmux.dev' : origin) + '/oauth/token';
  const dir = stateDirectory(env);
  return { origin, browserOrigin, tokenUrl, dir, file: join(dir, 'credentials.json'),
    clientId: env.ZENMUX_WORKBUDDY_CLIENT_ID };
}
function credentials(tokens, cfg, clientId, previous, requestedScope = scope) {
  if (typeof tokens.access_token !== 'string' || !tokens.access_token || !(Number(tokens.expires_in) > 0) || !Number.isFinite(Number(tokens.expires_in))) throw new Error('Invalid OAuth token response.');
  const refresh = tokens.refresh_token || previous?.refresh_token;
  if (typeof refresh !== 'string' || !refresh) throw new Error('OAuth did not return a refresh token.');
  if (tokens.token_type && tokens.token_type.toLowerCase() !== 'bearer') throw new Error('Unsupported OAuth token type.');
  return { origin: cfg.origin, client_id: clientId, access_token: tokens.access_token, refresh_token: refresh, expires_at: Date.now() + Number(tokens.expires_in) * 1000, scope: tokens.scope || previous?.scope || requestedScope, token_type: 'Bearer' };
}
export async function locked(cfg, operation, filename = 'oauth.lock') {
  await mkdir(cfg.dir, { recursive: true, mode: 0o700 });
  const path = join(cfg.dir, filename);
  const until = Date.now() + 20000;
  let handle;
  while (!handle) {
    try { handle = await open(path, 'wx', 0o600); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let recovering=false;
      try{
        await mkdir(path+'.recovery',{mode:0o700});recovering=true;
        const pid=Number(await readFile(path,'utf8'));
        if(Number.isInteger(pid)&&pid>0){try{process.kill(pid,0);}catch(probe){if(probe.code==='ESRCH')await unlink(path);}}
      }catch{}finally{if(recovering)await rmdir(path+'.recovery').catch(()=>{});}

      if (Date.now() > until) throw new Error(`CLI OAuth is busy. Retry later; after a crashed process, inspect ${path}.`);
      await new Promise(r => setTimeout(r, 50));
    }
  }
  try { await handle.writeFile(String(process.pid)); return await operation(); }
  finally { await handle.close(); await unlink(path); }
}
function validateSaved(saved, cfg) {
  if (!saved || saved.origin !== cfg.origin || (cfg.clientId && cfg.clientId !== saved.client_id)) throw new Error('Not signed in to this ZenMux WorkBuddy account. Run zenmux login first.');
  if (!saved.access_token || !saved.refresh_token || !Number.isFinite(saved.expires_at)) throw new Error('Invalid CLI credentials. Run zenmux login.');
}
export async function oauthStatus(env = process.env) {
  const cfg = oauthConfig(env);
  const saved = await optional(cfg.file);
  if (!saved) return { signedIn: false, origin: cfg.origin };
  validateSaved(saved, cfg);
  let refreshing=false;if(saved.refresh_state?.reason==='refresh_in_flight'){try{const pid=Number(await readFile(join(cfg.dir,'oauth.lock'),'utf8'));if(pid===saved.refresh_state.pid){process.kill(pid,0);refreshing=true;}}catch{}}
  const reauthorize=!!saved.refresh_state&&!refreshing;
  return { signedIn: !reauthorize, refreshing, reauthorizationRequired: reauthorize, reauthorizationId: saved.refresh_state?.startedAt || null, origin: cfg.origin, clientId: saved.client_id, expiresAt: new Date(saved.expires_at).toISOString(), accessTokenExpired: saved.expires_at <= Date.now() };
}
function reauthorizationError(){const error=new Error('ZenMux 登录已失效或刷新结果无法确认，请重新授权。');error.code='ZENMUX_REAUTH_REQUIRED';error.status=401;return error;}
export async function getAccessToken(env = process.env, fetchImpl) {
  const cfg = oauthConfig(env);
  return locked(cfg, async () => {
    let saved = await optional(cfg.file);
    validateSaved(saved, cfg);
    if(saved.refresh_state)throw reauthorizationError();
    if (saved.expires_at <= Date.now() + 60000) {
      const pending={...saved,refresh_state:{startedAt:Date.now(),pid:process.pid,reason:'refresh_in_flight'}};
      // Commit before dispatch: a crash or lost response must not replay a
      // possibly consumed rotating refresh token on the next request.
      await atomicJson(cfg.file,pending);
      let tokens;
      try {
        tokens=await request(cfg.tokenUrl, new URLSearchParams({ grant_type:'refresh_token',client_id:saved.client_id,refresh_token:saved.refresh_token }),fetchImpl,env);
      } catch(error) {
        const invalid=['invalid_grant','invalid_token','invalid_client','unauthorized_client'].includes(error.oauthCode);
        if(invalid||error.refreshOutcomeUnknown!==false&&!error.status){await atomicJson(cfg.file,{...pending,refresh_state:{...pending.refresh_state,reason:invalid?'refresh_rejected':'refresh_outcome_unknown'}});throw reauthorizationError();}
        if(error.refreshOutcomeUnknown){await atomicJson(cfg.file,{...pending,refresh_state:{...pending.refresh_state,reason:'refresh_outcome_unknown'}});throw reauthorizationError();}
        await atomicJson(cfg.file,saved);throw error;
      }
      try{
        if(typeof tokens.refresh_token!=='string'||!tokens.refresh_token)throw new Error('Missing rotated refresh token.');
        const next=credentials(tokens,cfg,saved.client_id,saved);
        await atomicJson(cfg.file,next);saved=next;
      }catch{throw reauthorizationError();}
    }
    return { accessToken: saved.access_token, expiresAt: saved.expires_at };
  });
}
export async function expireAccessToken(env=process.env, rejectedToken){
  const cfg=oauthConfig(env);return locked(cfg,async()=>{const saved=await optional(cfg.file);if(!saved||saved.access_token!==rejectedToken||saved.refresh_state)return;await atomicJson(cfg.file,{...saved,expires_at:0});});
}
export async function oauthLogout(env = process.env, fetchImpl) {
  const cfg = oauthConfig(env);
  return locked(cfg, async () => {
    const saved = await optional(cfg.file);
    let revoked = true;
    if (saved) {
      validateSaved(saved, cfg);
      try { await request(`${cfg.origin}/oauth/revoke`, new URLSearchParams({ client_id: saved.client_id, token: saved.refresh_token, token_type_hint: 'refresh_token' }), fetchImpl, env); }
      catch { revoked = false; }
    }
    await unlink(cfg.file).catch(e => { if (e.code !== 'ENOENT') throw e; });
    return { signedIn: false, revoked };
  });
}
function openBrowser(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open';
  const child = spawn(command, process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url], { detached: true, stdio: 'ignore', shell: false });
  child.on('error', () => {}); child.unref();
}
export async function oauthLogin(env = process.env, options = {}) {
  const cfg = oauthConfig(env), fetchImpl = options.fetch;
  const requestedScope = scope;
  // Serialize login with refresh/logout, so a late callback cannot undo logout.
  return locked(cfg, async () => {
    const clientId = cfg.clientId;
    if (!clientId || clientId.startsWith('REPLACE_')) throw new Error('A registered ZenMux WorkBuddy OAuth client ID is required.');
    const verifier = random(), state = random();
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const code = await new Promise((resolve, reject) => {
      let redirectUri, settled = false, reader;
      const input = options.input || process.stdin;
      const log = options.log || console.log;
      const remote = options.noBrowser || isRemoteLogin(env, options.platform || process.platform);
      const sockets = new Set();
      const stopReading = () => {
        if (reader) { reader.close(); input.pause(); input.unref?.(); }
      };
      const drainCallbackServer = responseSocket => new Promise(done => {
        server.close(done);
        server.closeIdleConnections();
        for (const socket of sockets) if (socket !== responseSocket) socket.destroy();
      });
      const finish = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stopReading();
        server.close();
        server.closeAllConnections();
        reject(error);
      };
      const consumeCallback = async (value, req, res) => {
        if (settled) { res?.writeHead(409).end('OAuth callback already handled.'); return; }
        let url;
        try {
          url = new URL(value);
          const expected = new URL(redirectUri);
          if (url.origin !== expected.origin || url.pathname !== expected.pathname || url.hash || url.username || url.password) throw new Error();
          if (url.searchParams.getAll('state').length !== 1 || url.searchParams.getAll('code').length > 1 || url.searchParams.getAll('error').length > 1) throw new Error();
          const received = Buffer.from(url.searchParams.get('state') || ''), stateBytes = Buffer.from(state);
          if (received.length !== stateBytes.length || !timingSafeEqual(received, stateBytes)) throw new Error();
          if (!url.searchParams.get('code') && !url.searchParams.has('error')) throw new Error();
        } catch {
          if (res) res.writeHead(400).end('Invalid OAuth callback.');
          else log('Invalid callback link. Paste the full URL from this login attempt, including code and state.');
          return;
        }
        if (url.searchParams.has('error')) {
          res?.writeHead(400).end('Authorization declined.');
          finish(new Error('ZenMux WorkBuddy authorization declined.'));
          return;
        }
        settled = true;
        clearTimeout(timer);
        stopReading();
        try {
          const tokens = await request(cfg.tokenUrl, new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code: url.searchParams.get('code'), redirect_uri: redirectUri, code_verifier: verifier }), fetchImpl, env);
          const saved = credentials(tokens, cfg, clientId, undefined, requestedScope);
          await atomicJson(cfg.file, saved);
          if (res) sendOAuthCompletion(res, clientId);
          await drainCallbackServer(req?.socket);
          resolve({ signedIn: true, origin: cfg.origin, clientId });
        } catch (error) {
          if (res && !res.headersSent) res.writeHead(400).end('Authorization failed. Return to your terminal.');
          await drainCallbackServer(req?.socket);
          reject(error);
        }
      };
      const server = createServer((req, res) => {
        res.setHeader('connection', 'close');
        let url;
        try { url = new URL(req.url || '/', redirectUri); } catch { res.writeHead(400).end(); return; }
        if (req.method !== 'GET' || url.pathname !== '/callback') { res.writeHead(404).end(); return; }
        void consumeCallback(url.href, req, res);
      });
      server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
      const timer = setTimeout(() => finish(new Error('OAuth login timed out.')), options.timeoutMs || 300000);
      server.once('error', finish);
      server.listen(0, '127.0.0.1', () => {
        redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
        const authorize = new URL('/oauth/authorize', cfg.browserOrigin);
        Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: requestedScope, state, code_challenge: challenge, code_challenge_method: 'S256' }).forEach(([k, v]) => authorize.searchParams.set(k, v));
        const url = authorize.toString();
        log(`Authorize ZenMux WorkBuddy:\n${url}`);
        if (options.input || (!options.onAuthorize && (input.isTTY || remote))) {
          log(remote
            ? 'Remote/headless login: open the URL on your computer. After authorization, the localhost page may fail to load. Copy its FULL URL and paste it here, then press Enter:'
            : 'Waiting for the browser callback. You can also paste the full callback URL here and press Enter:');
          reader = createInterface({ input, terminal: false, historySize: 0 });
          reader.on('line', line => { if (line.trim()) void consumeCallback(line.trim()); });
          reader.on('SIGINT', () => finish(new Error('OAuth login cancelled.')));
          reader.on('error', () => finish(new Error('Unable to read the callback link from terminal input.')));
        }
        if (options.onAuthorize) Promise.resolve(options.onAuthorize(url)).catch(finish);
        else if (!remote) (options.openBrowser || openBrowser)(url);
      });
    });
    return code;
  });
}
