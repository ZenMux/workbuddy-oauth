import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { readReference, saveImage } from '../src/image-files.mjs';

const png = { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRz0AAAAASUVORK5CYII=' };

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'zenmux-files-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('saves unique private files in the configured folder, ignoring user-supplied names and paths', async t => {
  const root = await temporary(t);
  const dir = join(root, 'Pictures', 'ZenMux');
  const env = { ZENMUX_WORKBUDDY_IMAGE_DIR: dir };
  const request = { ...png, path: join(root, 'secret.png'), filename: '../secret.png', prompt: 'secret' };
  const paths = await Promise.all([saveImage(env, request), saveImage(env, request)]);
  assert.notEqual(paths[0], paths[1]);
  for (const path of paths) {
    assert.equal(dirname(path), dir);
    assert.match(basename(path), /^zenmux-[\da-f-]{36}\.png$/);
    assert.equal(await readFile(path, 'base64'), png.data);
    assert.deepEqual(await readReference(path), png);
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
  }
  if (process.platform !== 'win32') assert.equal((await stat(dir)).mode & 0o777, 0o700);
});

test('checks JPEG and WebP headers and chooses a canonical output extension', async t => {
  const dir = await temporary(t);
  const env = { ZENMUX_WORKBUDDY_IMAGE_DIR: dir };
  const fixtures = [
    ['.JPEG', 'image/jpeg', '.jpg', 'ffd8ffc0000b080001000101011100ffd9'],
    ['.webp', 'image/webp', '.webp', '524946461600000057454250565038580a00000000000000000000000000'],
  ];
  for (const [suffix, mimeType, expected, hex] of fixtures) {
    const path = join(dir, '参考图' + suffix);
    const bytes = Buffer.from(hex, 'hex');
    await writeFile(path, bytes);
    const image = await readReference(path);
    assert.deepEqual(image, { mimeType, data: bytes.toString('base64') });
    assert.ok((await saveImage(env, image)).endsWith(expected));
  }
});

test('rejects URLs, non-absolute paths, directories, excessive size and spoofed files without echoing paths', async t => {
  const dir = await temporary(t);
  const oversized = join(dir, 'secret-big.png');
  const folder = join(dir, 'secret-folder.png');
  const mismatch = join(dir, 'secret-fake.jpg');
  const corrupt = join(dir, 'secret-bad.png');
  await mkdir(folder);
  await writeFile(oversized, png.data, 'base64');
  await truncate(oversized, 8 * 1024 * 1024 + 1);
  await writeFile(mismatch, png.data, 'base64');
  await writeFile(corrupt, 'secret');
  for (const path of [
    undefined, 'secret.png', 'https://secret.example/secret.png', 'file://' + oversized,
    '//secret/share/secret.png', '\\\\secret\\share\\secret.png', join(dir, 'secret-missing.png'),
    folder, oversized, mismatch, corrupt,
  ]) {
    await assert.rejects(readReference(path), error =>
      error.code === 'INVALID_IMAGE' && !error.message.includes('secret'));
  }
});

test('refuses links for both reference files and output directories', { skip: process.platform === 'win32' }, async t => {
  const dir = await temporary(t);
  const source = join(dir, 'source.png');
  const link = join(dir, 'link.png');
  const output = join(dir, 'output');
  await writeFile(source, png.data, 'base64');
  await symlink(source, link);
  await symlink(dir, output);
  await assert.rejects(readReference(link), { code: 'INVALID_IMAGE' });
  await assert.rejects(saveImage({ ZENMUX_WORKBUDDY_IMAGE_DIR: output }, png), { code: 'SAVE_FAILED' });
});

test('invalid image data and relative output directories fail without saving files', async t => {
  const dir = await temporary(t);
  const env = { ZENMUX_WORKBUDDY_IMAGE_DIR: dir };
  await assert.rejects(saveImage(env, { ...png, mimeType: 'image/jpeg' }), { code: 'INVALID_IMAGE' });
  await assert.rejects(saveImage(env, { ...png, data: 'not an image' }), { code: 'INVALID_IMAGE' });
  await assert.rejects(saveImage({ ZENMUX_WORKBUDDY_IMAGE_DIR: 'relative' }, png), { code: 'SAVE_FAILED' });
  assert.deepEqual(await readdir(dir), []);
});
