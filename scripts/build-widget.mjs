import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const output = process.argv[2];
if (!output) throw new Error('Provide a path for the bundled widget HTML.');
const template = await readFile(new URL('../ui/models-widget.html', import.meta.url), 'utf8');
const result = await build({
  entryPoints: [fileURLToPath(new URL('../ui/models-widget.mjs', import.meta.url))],
  bundle: true, minify: true, write: false, platform: 'browser', format: 'iife',
  legalComments: 'inline',
});
const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
await writeFile(output, template.replace('/*__ZENMUX_WIDGET__*/', () => script));
