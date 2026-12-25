// The process the mock servers listen in. It gets the saved replies of the collections that are served, and no secret.
import { log as rootLog } from '@host/main/log';
import type { MockCommand, MockMessage } from '@ext/http/shared/mock/mock.types';
import { createMockHost } from './mockHost';

const log = rootLog.child('http-mock-worker');

interface WorkerParentPort {
  on(event: 'message', listener: (event: { data: MockCommand }) => void): void;
  postMessage(message: MockMessage): void;
}

/** `null` outside a utility process (Electron types it as always there). */
const parentPort: WorkerParentPort | null = process.parentPort;
if (!parentPort) {
  log.error('parentPort is not available; this script must run as a utility process');
  process.exit(1);
}

const handle = createMockHost(message => parentPort.postMessage(message));
parentPort.on('message', ({ data }) => {
  handle(data).catch(err => log.error('a command of a mock server failed', err));
});
