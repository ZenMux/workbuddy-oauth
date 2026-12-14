import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, isAbsolute, join } from 'node:path';
import { checkedImage, decodeImage, ImageApiError, maxOutput, maxReference } from './image-api.mjs';

const extensions = new Map([['image/png', '.png'], ['image/jpeg', '.jpg'], ['image/webp', '.webp']]);

function localPath(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0') || path.startsWith('//')) return false;
  // Require an explicit drive and exclude network shares, device paths and NTFS streams.
  return process.platform !== 'win32' || /^[a-z]:[\\/][^:]*$/i.test(path);
}

export async function readReference(path) {
  const invalid = new ImageApiError('INVALID_IMAGE', 'Choose a local PNG, JPEG or WebP file up to 8 MiB using its absolute path.');
  if (!localPath(path)) throw invalid;
  const extension = extname(path).toLowerCase();
  const mimeType = extension === '.jpeg' ? 'image/jpeg' : [...extensions].find(([, ext]) => ext === extension)?.[0];
  if (!mimeType) throw invalid;
  try {
    const info = await lstat(path);
    if (!info.isFile() || !info.size || info.size > maxReference) throw invalid;
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.dev !== info.dev || stat.ino !== info.ino || stat.size !== info.size) throw invalid;
      // Bound reads even if the file grows after the size check.
      const bytes = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== stat.size) throw invalid;
      return checkedImage(bytes.subarray(0, offset), mimeType);
    } finally { await file.close(); }
  } catch { throw invalid; }
}

async function ensureDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await lstat(path)).isDirectory()) throw new Error('Expected a directory.');
}

export async function saveImage(env, image) {
  const { mimeType, data } = decodeImage(image?.data, image?.mimeType, maxOutput);
  const override = env?.ZENMUX_WORKBUDDY_IMAGE_DIR;
  const pictures = join(homedir(), 'Pictures');
  const directory = override || join(pictures, 'ZenMux');
  const failed = new ImageApiError('SAVE_FAILED', 'Could not save the generated image. Check folder permissions and free space.');
  if (!localPath(directory)) throw failed;
  try {
    if (!override) await ensureDirectory(pictures);
    await ensureDirectory(directory);
    const path = join(directory, 'zenmux-' + randomUUID() + extensions.get(mimeType));
    const file = await open(path, 'wx', 0o600);
    try {
      try { await file.writeFile(data, 'base64'); }
      finally { await file.close(); }
    } catch (error) {
      await unlink(path).catch(() => {});
      throw error;
    }
    return path;
  } catch { throw failed; }
}
