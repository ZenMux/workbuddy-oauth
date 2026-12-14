import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export function stateDirectory(env = process.env) {
  return env.ZENMUX_WORKBUDDY_HOME || join(homedir(), '.config', 'zenmux', 'workbuddy-oauth');
}

export async function readOptional(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    if (!(await lstat(path)).isFile()) throw new Error('Expected a regular configuration file.');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temp = join(dirname(path), '.zenmux-' + randomUUID());
  try {
    const file = await open(temp, 'wx', 0o600);
    try {
      await file.writeFile(JSON.stringify(value, null, 2) + '\n');
      await file.sync();
    } finally { await file.close(); }
    await rename(temp, path);
  } finally { await unlink(temp).catch(() => {}); }
}
