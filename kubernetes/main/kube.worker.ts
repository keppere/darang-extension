// ──────────────────────────────────────────────
// kube-worker.ts — one utility process per connected Kubernetes cluster.
//
// Owns the client for one cluster: its credentials, its discovery cache and its watches. A big list or a
// chatty watch costs this process, not the main thread, and a cluster that hangs or crashes takes only its
// own tabs with it. Main sends requests; the only thing this process volunteers is a watch's signals.
// The logic is in kube/workerHost.ts.
// ──────────────────────────────────────────────

import { createKubeWorkerHost } from './workerHost';
import type { KubeWorkerMessage, KubeWorkerRequest } from './workerProtocol';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('kube-worker');

interface WorkerParentPort {
  on(event: 'message', listener: (e: { data: KubeWorkerRequest }) => void): void;
  postMessage(message: KubeWorkerMessage): void;
}

const parentPort: WorkerParentPort | null = process.parentPort;
if (!parentPort) {
  log.error('parentPort is not available; this script must run as a utility process');
  process.exit(1);
}

const host = createKubeWorkerHost(message => parentPort.postMessage(message));
parentPort.on('message', ({ data }) => void host.handle(data));
process.on('exit', () => host.close());
