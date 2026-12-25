// The process scripts run in. It gets what one script may see and nothing else: no secret, no path, no way to send.
import wasm from '@jitl/quickjs-wasmfile-release-sync/wasm';
import { log as rootLog } from '@host/main/log';
import type { ScriptInput, ScriptProcessMessage } from '@ext/http/shared/scripts/script.types';
import { createScriptRunner } from './interpreter';

const log = rootLog.child('http-scripts-worker');

interface WorkerParentPort {
  on(event: 'message', listener: (event: { data: ScriptInput }) => void): void;
  postMessage(message: ScriptProcessMessage): void;
}

/** `null` outside a utility process (Electron types it as always there). */
const parentPort: WorkerParentPort | null = process.parentPort;
if (!parentPort) {
  log.error('parentPort is not available; this script must run as a utility process');
  process.exit(1);
}

const run = await createScriptRunner(wasm, log);

async function answer(input: ScriptInput): Promise<void> {
  try {
    parentPort?.postMessage({ type: 'outcome', outcome: await run(input) });
  } catch (err) {
    log.error('a script could not be run', err);
    // Main reports the script as failed and starts a new process for the next one.
    process.exit(1);
  }
}

parentPort.on('message', ({ data }) => void answer(data));
parentPort.postMessage({ type: 'ready' });
