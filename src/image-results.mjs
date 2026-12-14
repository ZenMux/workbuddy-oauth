import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { atomicJson, readOptional, stateDirectory } from './storage.mjs';

const retention = 30 * 60 * 1000;
const jobId = /^[A-Za-z0-9_-]{32}$/;
const directory = env => join(stateDirectory(env), 'image-jobs');

// The worker survives a WorkBuddy MCP restart. Persist progress and final
// filesystem paths only. Prompt text and reference bytes travel over IPC.
export async function createImageJob(env, requestKey) {
  const id = requestKey || randomBytes(24).toString('base64url');
  if (!jobId.test(id)) throw new Error('Invalid task ID.');
  const path = join(directory(env), id);
  await mkdir(directory(env), { recursive: true, mode: 0o700 });
  // Only one worker can claim the same WorkBuddy submission, even if its
  // original stdio process was replaced while waiting for the response.
  try { await mkdir(path, { mode: 0o700 }); }
  catch (error) {
    if (!requestKey || error.code !== 'EEXIST') throw error;
    return { id, reused: true };
  }
  const file = join(path, 'job.json');
  const signal = AbortSignal.timeout(5 * 60 * 1000);
  await atomicJson(file, { results: null, expires: Date.now() + retention, pid: process.pid });
  const finish = results => atomicJson(file, { results, expires: Date.now() + retention });
  return { id, signal, finish };
}

export async function cleanImageJobs(env) {
  const dir = directory(env);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !jobId.test(entry.name)) continue;
    const path = join(dir, entry.name);
    const info = await stat(path).catch(() => null);
    if (!info || info.mtimeMs > Date.now() - retention) continue;
    const job = await readOptional(join(path, 'job.json')).catch(() => null);
    if (!job || job.expires <= Date.now()) await rm(path, { recursive: true, force: true }).catch(() => {});
  }
}

// Only the short wait is repeated. A status request never calls a model.
export async function waitForImageJob(env, id, waitMs) {
  if (typeof id !== 'string' || !jobId.test(id)) return;
  const file = join(directory(env), id, 'job.json');
  const deadline = Date.now() + waitMs;
  for (;;) {
    const job = await readOptional(file);
    if (!job || job.expires <= Date.now()) return;
    if (job.results) return job.results;
    if (!Number.isInteger(job.pid) || job.pid < 1) return;
    try { process.kill(job.pid, 0); }
    catch (error) {
      if (error.code !== 'ESRCH') throw error;
      // The worker may have finished between the read and the process check.
      return (await readOptional(file))?.results ?? undefined;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    await delay(Math.min(350, remaining));
  }
}
