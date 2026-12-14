import { fork } from 'node:child_process';
import { join } from 'node:path';
import { apiBaseUrl, defaultApiBaseUrl } from './gateway.mjs';
import { savedModelGateway } from './models.mjs';
import { oauthStatus } from './oauth.mjs';
import { readOptional, stateDirectory } from './storage.mjs';

const checks = new WeakMap();
const timeoutMs = 1500;

function isLocalRecord(record) {
  if (typeof record?.origin !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(record.origin)) return false;
  return Number(record.origin.split(':').pop()) <= 65535 &&
    typeof record.key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(record.key);
}

export async function contactGateway(record, action = 'health') {
  if (!isLocalRecord(record)) return false;
  try {
    if (record.pid !== undefined) {
      if (!Number.isSafeInteger(record.pid) || record.pid <= 0) return false;
      process.kill(record.pid, 0);
    }
    // A different service can own the port after a reboot, even if the PID
    // has been recycled. Check for the gateway's 401 before sending its key.
    const probe = await fetch(record.origin + '/_workbuddy/health', {
      signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
    });
    if (probe.status !== 401) { await probe.body?.cancel(); return false; }
    if ((await probe.json())?.error?.type !== 'zenmux_gateway_error') return false;
    const response = await fetch(record.origin + '/_workbuddy/' + action, {
      method: action === 'stop' ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + record.key },
      signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
    });
    await response.body?.cancel();
    return response.status === 204;
  } catch { return false; }
}

export async function liveGateway(env) {
  const record = await readOptional(join(stateDirectory(env), 'gateway.json'));
  if ((record?.apiBase ?? defaultApiBaseUrl) !== apiBaseUrl(env)) return null;
  return await contactGateway(record) ? record : null;
}

// Re-evaluated under lifecycle.lock by the child, so a concurrent logout or
// explicit endpoint change always wins over a background health check.
export async function recoveryTarget(env) {
  if (!env.ZENMUX_WORKBUDDY_CLIENT_ID || !(await oauthStatus(env)).signedIn) return null;
  const dir = stateDirectory(env);
  let record = await readOptional(join(dir, 'gateway.json'));
  if (!record) {
    record = await savedModelGateway(env);
    if (!record) return null;
    const catalog = await readOptional(join(dir, 'catalog.json'));
    if (catalog?.source) {
      const [url] = JSON.parse(catalog.source);
      if (url !== apiBaseUrl(env) + '/models') return null;
      record.apiBase = apiBaseUrl(env);
    }
    record.fromModels = true;
  }
  if ((record.apiBase ?? defaultApiBaseUrl) !== apiBaseUrl(env)) return null;
  return isLocalRecord(record) ? record : null;
}

async function checkAndRestore(env) {
  const target = await recoveryTarget(env);
  if (!target) return null;
  if (!target.fromModels && await contactGateway(target)) return target;
  // Never hold lifecycle.lock while waiting for the child that acquires it.
  const worker = fork(new URL('./cli.mjs', import.meta.url), ['_daemon', 'recover'], {
    env, execArgv: [], detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const ready = await new Promise(resolve => {
    const timer = setTimeout(() => finish(false), 4500);
    function finish(ok) {
      clearTimeout(timer);
      worker.off('exit', failed);
      worker.off('message', message);
      worker.unref();
      worker.channel?.unref();
      resolve(ok);
    }
    function failed() { finish(false); }
    function message(value) { finish(value?.ready === true); }
    worker.once('message', message);
    worker.once('error', failed);
    worker.once('exit', failed);
  });
  return ready ? liveGateway(env) : null;
}

export function ensureGateway(env) {
  if (!checks.has(env)) {
    const pending = checkAndRestore(env).catch(() => null).finally(() => checks.delete(env));
    checks.set(env, pending);
  }
  return checks.get(env);
}

// WorkBuddy can retire a stdio process at any time. The timer only lives for
// the connection and cannot keep an inactive plugin alive.
export function monitorGateway(env, intervalMs = 15000) {
  let timer, closed = false;
  let delay = intervalMs;
  async function poll() {
    const connected = await ensureGateway(env);
    if (closed) return;
    timer = setTimeout(poll, delay).unref();
    delay = connected ? intervalMs : Math.min(60000, delay * 2);
  }
  void poll();
  return () => { closed = true; clearTimeout(timer); };
}
