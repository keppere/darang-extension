// ──────────────────────────────────────────────
// bridge/kube.api.ts — Kubernetes clusters (the `kube:` channels, carried by the extension bridge)
// ──────────────────────────────────────────────

import type { KubeClusterDraft, KubeImportSource } from '@ext/kubernetes/shared/types';
import type { IpcRequest } from '@shared/types/ipc.types';
import type { IpcEvents } from '@shared/types/ipc.events';
import { extensionInvoke, onExtensionEvent } from '@host/renderer/ipc';

export const kubeApi = {
  detectLocal: () => extensionInvoke('kube:detect-local'),
  importPreview: (source: KubeImportSource) => extensionInvoke('kube:import-preview', { source }),
  list: () => extensionInvoke('kube:list'),
  add: (draft: KubeClusterDraft) => extensionInvoke('kube:add', draft),
  update: (draft: KubeClusterDraft & { id: string }) => extensionInvoke('kube:update', draft),
  remove: (id: string) => extensionInvoke('kube:remove', { id }),
  connect: (id: string) => extensionInvoke('kube:connect', { id }),
  test: (req: IpcRequest<'kube:test'>) => extensionInvoke('kube:test', req),
  disconnect: (id: string) => extensionInvoke('kube:disconnect', { id }),
  trustExec: (req: IpcRequest<'kube:trust-exec'>) => extensionInvoke('kube:trust-exec', req),
  discover: (id: string, refresh?: boolean) => extensionInvoke('kube:discover', { id, refresh }),
  namespaces: (id: string) => extensionInvoke('kube:namespaces', { id }),
  listResources: (req: IpcRequest<'kube:list-resources'>) =>
    extensionInvoke('kube:list-resources', req),
  object: (req: IpcRequest<'kube:object'>) => extensionInvoke('kube:object', req),
  revealSecret: (req: IpcRequest<'kube:reveal-secret'>) =>
    extensionInvoke('kube:reveal-secret', req),
  events: (req: IpcRequest<'kube:events'>) => extensionInvoke('kube:events', req),
  watchStart: (req: IpcRequest<'kube:watch-start'>) => extensionInvoke('kube:watch-start', req),
  watchStop: (id: string, watchId: string) => extensionInvoke('kube:watch-stop', { id, watchId }),
  reachabilityGet: (id: string) => extensionInvoke('kube:reachability-get', { id }),
  setVisible: (id: string, visible: boolean) => extensionInvoke('kube:visible', { id, visible }),
  forwardOpen: (req: IpcRequest<'kube:forward-open'>) => extensionInvoke('kube:forward-open', req),
  forwardClose: (req: IpcRequest<'kube:forward-close'>) =>
    extensionInvoke('kube:forward-close', req),
  forwardList: (req: IpcRequest<'kube:forward-list'>) => extensionInvoke('kube:forward-list', req),
  forwardOpenBrowser: (req: IpcRequest<'kube:forward-open-browser'>) =>
    extensionInvoke('kube:forward-open-browser', req),
  forwardSavedList: (req: IpcRequest<'kube:forward-saved-list'>) =>
    extensionInvoke('kube:forward-saved-list', req),
  forwardSavedSave: (req: IpcRequest<'kube:forward-saved-save'>) =>
    extensionInvoke('kube:forward-saved-save', req),
  forwardSavedRemove: (req: IpcRequest<'kube:forward-saved-remove'>) =>
    extensionInvoke('kube:forward-saved-remove', req),
  kubectlStatus: (req: IpcRequest<'kube:kubectl-status'>) =>
    extensionInvoke('kube:kubectl-status', req),
  kubectlEnable: (req: IpcRequest<'kube:kubectl-enable'>) =>
    extensionInvoke('kube:kubectl-enable', req),
  kubectlStart: (req: IpcRequest<'kube:kubectl-start'>) =>
    extensionInvoke('kube:kubectl-start', req),
  kubectlStop: (req: IpcRequest<'kube:kubectl-stop'>) => extensionInvoke('kube:kubectl-stop', req),
  terminalStatus: (req: IpcRequest<'kube:terminal-status'>) =>
    extensionInvoke('kube:terminal-status', req),
  terminalEnable: (req: IpcRequest<'kube:terminal-enable'>) =>
    extensionInvoke('kube:terminal-enable', req),
  terminalOpen: (req: IpcRequest<'kube:terminal-open'>) =>
    extensionInvoke('kube:terminal-open', req),
  kubectlInstallOptions: () => extensionInvoke('kube:kubectl-install-options'),
  kubectlInstall: () => extensionInvoke('kube:kubectl-install'),
  kubectlInstallCancel: (req: IpcRequest<'kube:kubectl-install-cancel'>) =>
    extensionInvoke('kube:kubectl-install-cancel', req),
  helmReleases: (req: IpcRequest<'kube:helm-releases'>) =>
    extensionInvoke('kube:helm-releases', req),
  helmRelease: (req: IpcRequest<'kube:helm-release'>) => extensionInvoke('kube:helm-release', req),
  metrics: (req: IpcRequest<'kube:metrics'>) => extensionInvoke('kube:metrics', req),
  promRange: (req: IpcRequest<'kube:prom-range'>) => extensionInvoke('kube:prom-range', req),
  promTest: (req: IpcRequest<'kube:prom-test'>) => extensionInvoke('kube:prom-test', req),
  rbacRules: (req: IpcRequest<'kube:rbac-rules'>) => extensionInvoke('kube:rbac-rules', req),
  rbacCan: (req: IpcRequest<'kube:rbac-can'>) => extensionInvoke('kube:rbac-can', req),
  rbacWhoCan: (req: IpcRequest<'kube:rbac-who-can'>) => extensionInvoke('kube:rbac-who-can', req),
  logsStart: (req: IpcRequest<'kube:logs-start'>) => extensionInvoke('kube:logs-start', req),
  logsSelectorStart: (req: IpcRequest<'kube:logs-selector-start'>) =>
    extensionInvoke('kube:logs-selector-start', req),
  execStart: (req: IpcRequest<'kube:exec-start'>) => extensionInvoke('kube:exec-start', req),
  write: (req: IpcRequest<'kube:write'>) => extensionInvoke('kube:write', req),
  streamWrite: (req: IpcRequest<'kube:stream-write'>) => extensionInvoke('kube:stream-write', req),
  streamResize: (req: IpcRequest<'kube:stream-resize'>) =>
    extensionInvoke('kube:stream-resize', req),
  streamStop: (id: string, streamId: string) =>
    extensionInvoke('kube:stream-stop', { id, streamId }),
  onStreamEvent: (callback: (event: IpcEvents['kube:stream-event']) => void) =>
    onExtensionEvent('kube:stream-event', callback),
  indexRun: (id: string) => extensionInvoke('kube:index-run', { id }),
  indexSearch: (query: string, limit?: number) =>
    extensionInvoke('kube:index-search', { query, limit }),
  onReachability: (callback: (state: IpcEvents['kube:reachability']) => void) =>
    onExtensionEvent('kube:reachability', callback),
  onWatchBatch: (callback: (batch: IpcEvents['kube:watch-batch']) => void) =>
    onExtensionEvent('kube:watch-batch', callback)
};
