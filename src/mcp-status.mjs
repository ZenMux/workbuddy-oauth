// This tool exposes connection status only. WorkBuddy runs the CLI login
// through preAuth before it starts the connector.
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { readOptional, stateDirectory } from './storage.mjs';

const tool = {
  name: 'zenmux_connection_status',
  description: 'Check whether ZenMux OAuth and the local model gateway are ready.',
  inputSchema: { type: 'object', additionalProperties: false },
};

async function connected() {
  try {
    const state = stateDirectory();
    const credentials = await readOptional(join(state, 'credentials.json'));
    if (!credentials || credentials.refresh_state || !credentials.refresh_token ||
        credentials.client_id !== process.env.ZENMUX_WORKBUDDY_CLIENT_ID) return false;
    const route = await readOptional(join(state, 'gateway.json'));
    if (!route || !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(route.origin) ||
        typeof route.key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(route.key)) return false;
    return (await fetch(route.origin + '/_workbuddy/health', {
      headers: { authorization: 'Bearer ' + route.key },
      signal: AbortSignal.timeout(1500),
      redirect: 'error',
    })).status === 204;
  } catch { return false; }
}

const protocols = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
function write(value) { process.stdout.write(JSON.stringify(value) + '\n'); }

async function handle(input) {
  let message;
  try { message = JSON.parse(input); }
  catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    write({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } });
    return;
  }
  if (!Object.hasOwn(message, 'id')) return;
  const base = { jsonrpc: '2.0', id: message.id };
  switch (message.method) {
    case 'initialize': {
      const requested = message.params?.protocolVersion;
      write({ ...base, result: {
        protocolVersion: protocols.has(requested) ? requested : '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'zenmux-workbuddy-status', version: '0.0.2' },
      } });
      break;
    }
    case 'ping': write({ ...base, result: {} }); break;
    case 'tools/list': write({ ...base, result: { tools: [tool] } }); break;
    case 'tools/call':
      if (message.params?.name === tool.name) {
        const text = (await connected())
          ? 'ZenMux connected. Select a ZenMux model for Responses.'
          : 'ZenMux disconnected. Connect ZenMux Model Access in WorkBuddy.';
        write({ ...base, result: { content: [{ type: 'text', text }] } });
      } else {
        write({ ...base, error: { code: -32602, message: 'Unknown tool' } });
      }
      break;
    default: write({ ...base, error: { code: -32601, message: 'Method not found' } });
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (line.trim()) await handle(line);
}
