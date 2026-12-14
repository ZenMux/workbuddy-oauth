import { readFile } from 'node:fs/promises';
import { ensureGateway } from './gateway-recovery.mjs';

// A new conversation may need the local model before MCP is connected.
// Only read the installed connector config. Leave hook input and stdout alone.
try {
  const config = JSON.parse(await readFile(new URL('../../cli.json', import.meta.url), 'utf8'));
  await ensureGateway({ ...process.env, ...config.env });
} catch {
  // A failed check must not prevent starting a conversation with another model.
}
