import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const output = process.argv[2];
if (!output) throw new Error('Provide a path for the bundled widget HTML.');
const widget = process.argv[3] || 'models';
if (!['models', 'image'].includes(widget)) throw new Error('Expected a models or image widget.');
const template = await readFile(new URL(`../ui/${widget}-widget.html`, import.meta.url), 'utf8');
const result = await build({
  entryPoints: [fileURLToPath(new URL(`../ui/${widget}-widget.mjs`, import.meta.url))],
  bundle: true, minify: true, write: false, platform: 'browser', format: 'iife',
  legalComments: 'inline', pure: ['console.debug'],
});
const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
await writeFile(output, template.replace('/*__ZENMUX_WIDGET__*/', () => script));
