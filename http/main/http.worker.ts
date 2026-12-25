// The process requests are sent from. It gets filled-in requests, secrets included, from main; what it answers is masked.
import { log as rootLog } from '@host/main/log';
import { createHttpEngine } from './engine/engine';
import type { EngineAnswer, EngineCommand } from './engine/protocol';
import { defaultSecureContext } from './engine/secureContext';

const log = rootLog.child('http-worker');

interface WorkerParentPort {
  on(event: 'message', listener: (event: { data: EngineCommand }) => void): void;
  postMessage(message: EngineAnswer): void;
}

/** `null` outside a utility process (Electron types it as always there). */
const parentPort: WorkerParentPort | null = process.parentPort;
if (!parentPort) {
  log.error('parentPort is not available; this script must run as a utility process');
  process.exit(1);
}

const handle = createHttpEngine({
  post: answer => parentPort.postMessage(answer),
  secureContext: defaultSecureContext,
  log
});
parentPort.on('message', ({ data }) => void handle(data));
