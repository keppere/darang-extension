import { webContents } from 'electron';
import { sendToWindow } from '@host/main/ipcEvents';
import { createPtyHost } from '@host/main/terminal';
import type { MainContext } from '@host/main/lifecycle';
import { KubeSessionManager } from './KubeSessionManager';
import { KubectlRunner } from './kubectl';
import { deliverInProcess, IN_PROCESS_OWNER } from './inProcess';
import { KubectlInstaller } from './kubectlInstall';
import { TerminalManager } from './terminal/TerminalManager';

/** The extension's `ctx.workers`, set when it activates: a packaged extension forks through the host bootstrap. */
let workerHost: MainContext['workers'] | undefined;

/** Called once from `activate` with the extension's `ctx.workers`. */
export function setKubeWorkers(workers: MainContext['workers']): void {
  workerHost = workers;
}

/**
 * The app's Kubernetes sessions: one `kube-worker` utility process per open cluster, and watch batches
 * delivered to the window that asked (`kube:watch-batch`).
 */
export const kubeSessions = new KubeSessionManager(
  () => {
    if (!workerHost) throw new Error('Kubernetes has not started yet.');
    const child = workerHost.fork('kube-worker', { serviceName: 'Darang Kubernetes' });
    return {
      post: request => child.postMessage(request),
      onMessage: listener => child.on('message', listener),
      onExit: listener => child.on('exit', code => listener(code)),
      kill: () => child.kill()
    };
  },
  (ownerId, batch) => {
    const owner = webContents.fromId(ownerId);
    // Watch batches and the events of logs and shells share one hand-off, told apart by what they carry.
    if (owner && !owner.isDestroyed()) {
      if ('streamId' in batch) sendToWindow(owner, 'kube:stream-event', batch);
      else sendToWindow(owner, 'kube:watch-batch', batch);
    }
  }
);

/** The local `kubectl` runs, whose output reaches the window that started them like a log or a shell does. */
export const kubectlRunner = new KubectlRunner((ownerId, event) => {
  // The assistant's own runs are read in main, never sent to a window.
  if (ownerId === IN_PROCESS_OWNER) {
    deliverInProcess(event);
    return;
  }
  const owner = webContents.fromId(ownerId);
  if (owner && !owner.isDestroyed()) sendToWindow(owner, 'kube:stream-event', event);
});

/** The managed `kubectl` installation runs, whose progress reaches the window that started them. */
export const kubectlInstaller = new KubectlInstaller((ownerId, event) => {
  const owner = webContents.fromId(ownerId);
  if (owner && !owner.isDestroyed()) sendToWindow(owner, 'kube:stream-event', event);
});

/** The cluster shells, run in the host's pty-worker. */
export const terminalManager = new TerminalManager(createPtyHost(), (ownerId, event) => {
  const owner = webContents.fromId(ownerId);
  if (owner && !owner.isDestroyed()) sendToWindow(owner, 'kube:stream-event', event);
});
