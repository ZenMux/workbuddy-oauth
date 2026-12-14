#!/usr/bin/env node
import { fork } from 'node:child_process';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureModels, repointModels } from './models.mjs';
import { apiBaseUrl, defaultApiBaseUrl, startGateway } from './gateway.mjs';
import { loadCatalog, selectedModels } from './catalog.mjs';
import { startModelSettings } from './model-settings.mjs';
import { contactGateway, ensureGateway, liveGateway, recoveryTarget } from './gateway-recovery.mjs';
import { locked, oauthConfig, oauthLogin, oauthLogout, oauthStatus } from './oauth.mjs';
import { atomicJson, readOptional, stateDirectory } from './storage.mjs';

const env = process.env;
const recordFile = join(stateDirectory(env), 'gateway.json');
const selectionFile = join(stateDirectory(env), 'models-selection.json');

async function syncModels(gateway) {
  const catalog = await loadCatalog(env);
  const selection = await readOptional(selectionFile);
  await configureModels(env, gateway, selectedModels(catalog, selection?.ids));
}

async function daemon(mode) {
  const recovering = mode === 'recover';
  const previous = recovering ? await recoveryTarget(env) : await readOptional(recordFile);
  if (recovering && !previous) return;
  const apiBase = apiBaseUrl(env);
  const switching = previous && (previous.apiBase ?? defaultApiBaseUrl) !== apiBase;
  async function notifyReady() {
    if (!process.connected) return;
    await new Promise(resolve => process.send({ ready: true }, resolve));
    process.disconnect();
  }
  if (mode === 'login' || mode === 'login-link') {
    await oauthLogin(env, {
      log: () => {},
      onAuthorize: url => new Promise((resolve, reject) => {
        process.send({ url }, error => {
          if (error) { reject(error); return; }
          if (mode === 'login-link' && process.connected) process.disconnect();
          resolve();
        });
      }),
    });
    if (!switching && await contactGateway(previous)) {
      await syncModels(previous);
      await notifyReady();
      return;
    }
  } else {
    if (!recovering && !(await oauthStatus(env)).signedIn) throw new Error('Sign in through the WorkBuddy connector first.');
    if (!switching && await contactGateway(previous)) {
      if (recovering && previous.fromModels) {
        await atomicJson(recordFile, { origin: previous.origin, key: previous.key, apiBase });
      }
      await notifyReady();
      return;
    }
  }
  let gateway;
  let stopping = false;
  // Keep the endpoint for the next launch. Only logout clears the record.
  async function stop() {
    if (stopping) return;
    stopping = true;
    await gateway?.close();
  }
  const priorPort = previous && !switching && /^http:\/\/127\.0\.0\.1:[0-9]+$/.test(previous.origin)
    ? Number(new URL(previous.origin).port) : undefined;
  const onStop = () => { void stop(); };
  try {
    gateway = await startGateway(env, { port: priorPort, key: switching ? undefined : previous?.key, onStop });
  } catch (error) {
    if (!recovering || error.code !== 'EADDRINUSE') throw error;
    // Never terminate the process occupying the old port, or reuse its key.
    gateway = await startGateway(env, { onStop });
  }
  process.once('SIGTERM', () => { void stop(); });
  process.once('SIGINT', () => { void stop(); });
  try {
    const record = { origin: gateway.origin, key: gateway.key, apiBase, pid: process.pid };
    const repoint = recovering && record.origin !== previous.origin;
    if (repoint) await repointModels(env, previous, record);
    if (!recovering) await syncModels(record);
    try {
      await atomicJson(recordFile, record);
    } catch (error) {
      if (repoint) await repointModels(env, record, previous);
      throw error;
    }
    if (switching) await contactGateway(previous, 'stop');
    await notifyReady();
  } catch (error) {
    await stop();
    throw error;
  }
}

async function startAuth({ linkOnly = false, settings = false } = {}) {
  if (!oauthConfig(env).clientId || oauthConfig(env).clientId.startsWith('REPLACE_')) throw new Error('Set ZENMUX_WORKBUDDY_CLIENT_ID to the registered WorkBuddy OAuth client.');
  const child = fork(fileURLToPath(import.meta.url), ['_daemon', settings ? 'models' : linkOnly ? 'login-link' : 'login'], {
    detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  await new Promise((resolve, reject) => {
    let timer = setTimeout(() => {
      child.kill();
      reject(new Error('Authorization preparation timed out.'));
    }, 8500);
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('ZenMux authorization or model setup failed.'));
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.on('message', message => {
      if (message.error) {
        clearTimeout(timer);
        reject(new Error(message.error));
        return;
      }
      if (message.url) {
        clearTimeout(timer);
        console.log(message.url);
        if (linkOnly) {
          child.unref();
          child.channel?.unref();
          resolve();
          return;
        }
        timer = setTimeout(() => {
          child.kill();
          reject(new Error('ZenMux authorization timed out.'));
        }, 300000);
      } else if (message.ready) {
        clearTimeout(timer);
        child.unref();
        child.channel?.unref();
        resolve();
      }
    });
  });
}

const command = process.argv[2];
try {
  if (command === 'auth') await startAuth();
  else if (command === 'login') {
    if (await ensureGateway(env)) {
      console.log('ZenMux connected');
    } else {
      await startAuth({ linkOnly: true });
    }
  }
  else if (command === 'models') {
    await ensureGateway(env);
    await startAuth({ linkOnly: true, settings: true });
  } else if (command === 'sync') {
    await ensureGateway(env);
    await locked(oauthConfig(env), async () => {
      const gateway = await liveGateway(env);
      if (!gateway) throw new Error('请先连接 ZenMux。');
      await syncModels(gateway);
      console.log('WorkBuddy 模型已更新。');
    }, 'lifecycle.lock');
  } else if (command === 'status') {
    if (await ensureGateway(env)) console.log('ZenMux connected');
    else { console.log('ZenMux disconnected'); process.exitCode = 1; }
  } else if (command === 'logout') await locked(oauthConfig(env), async () => {
    const record = await readOptional(recordFile);
    const result = await oauthLogout(env);
    if (record) await contactGateway(record, 'stop');
    await unlink(recordFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await configureModels(env, null);
    console.log(result.revoked ? 'ZenMux disconnected' : 'ZenMux disconnected locally; revoke the grant in your ZenMux account.');
  }, 'lifecycle.lock');
  else if (command === '_daemon' && process.argv[3] === 'models') {
    try {
      await startModelSettings(env, () => liveGateway(env), url => new Promise((resolve, reject) => {
        process.send({ url }, error => {
          if (error) { reject(error); return; }
          if (process.connected) process.disconnect();
          resolve();
        });
      }));
    } catch {
      if (process.connected) process.send({ error: '无法打开模型设置。请确认 ZenMux 已连接且模型目录可访问。' });
    }
  } else if (command === 'serve' || command === '_daemon') {
    await locked(oauthConfig(env), () => daemon(command === 'serve' ? 'restore' : process.argv[3]), 'lifecycle.lock');
  }
  else throw new Error('Use zenmux-workbuddy login, auth, models, sync, status, logout, or serve.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
