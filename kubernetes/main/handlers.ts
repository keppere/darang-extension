import { randomUUID } from 'crypto';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { app, shell } from 'electron';
import type { ExtensionIpc } from '@host/main/ipc';
import { broadcast } from '@host/main/ipcEvents';
import {
  requestSync,
  requireUserId,
  secretKeyService,
  waitForRotation,
  SealedConnectionStore
} from '@host/main/sealedConnections';
import {
  getConnectionCapabilities,
  type DbTunnelProvider,
  type SocketTunnelHandle
} from '@host/main/dbTunnels';
// The `kube:` channels this file registers, merged into IpcChannels.
import type {} from '../shared/ipc';
import { kubeSessions, kubectlRunner, kubectlInstaller, terminalManager } from './kubeSessions';
import { KubeLocalFlagRepository } from './KubeLocalFlagRepository';
import {
  checkKubectl,
  defaultManagedRoot,
  findKubectl,
  setManagedKubectlRoot,
  splitCommandLine
} from './kubectl';
import { checkTerminalOpen, TERMINAL_READ_ONLY_MESSAGE } from './terminal/openRules';
import { installCommands, kubectlTarget, managedKubectlInfo } from './kubectlInstall';
import type { ConnectionConfig, DialectId } from '@shared/types/connection.types';
import { KubeExecTrustRepository } from './KubeExecTrustRepository';
import { KubeForwardRepository } from './KubeForwardRepository';
import { checkForward } from './client/targetCheck';
import { KubeIndexRepository } from './KubeIndexRepository';
import { connect, ensureOpen, runIndex } from './clusterSession';
import {
  KUBE_CONNECTION_KIND,
  type KubeClusterConfig,
  type KubeReachability
} from '@ext/kubernetes/shared/types';
import {
  buildMinimalConfig,
  describeContexts,
  detectLocalKubeconfigs,
  parseKubeconfig,
  readKubeconfigFile
} from './kubeconfig';
import {
  assertPathPrefix,
  assertProvider,
  assertRange,
  assertTarget
} from '@ext/kubernetes/shared/kubePromql';
import {
  checkExecCommand,
  checkFieldSelector,
  checkLabelSelector,
  checkStreamInput,
  checkWrite,
  isDryRunWrite,
  FIELD_SELECTOR_PATTERN,
  LABEL_SELECTOR_PATTERN,
  nameConfirmationProblem,
  productionConfirmProblem
} from './accessRules';

export { LABEL_SELECTOR_PATTERN, FIELD_SELECTOR_PATTERN, checkLabelSelector, checkFieldSelector };

import { importSessions } from './importSessions';
import {
  buildCluster,
  isLocalOnlyCluster,
  lockedCluster,
  toClusterConfig,
  type KubeClusterFields
} from './clusterStore';
import {
  execOf,
  isExecTrusted,
  needsApproval,
  openFields,
  prepareCluster,
  requireClusterRow,
  requireSecretKey
} from './clusterAccess';
import { errorMessage } from '@shared/utils/errors';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('kube');

/** Windows that already have a listener for their own closing, so each is hooked once. */
const watchedWindows = new Set<number>();

/** Make sure what a window opened (watches, logs, shells) is stopped when the window goes or reloads. */
function watchOwner(owner: Electron.WebContents): void {
  if (watchedWindows.has(owner.id)) return;
  watchedWindows.add(owner.id);
  const drop = () => {
    kubeSessions.dropOwner(owner.id);
    kubectlRunner.dropOwner(owner.id);
    kubectlInstaller.dropOwner(owner.id);
    terminalManager.dropOwner(owner.id);
  };
  owner.once('destroyed', () => {
    watchedWindows.delete(owner.id);
    drop();
  });
  // A reload keeps the window but loses the page that was listening: its streams have no one to tell.
  owner.on('did-navigate', drop);
  owner.on('render-process-gone', drop);
}

/** Broadcast reachability changes to every open window. */
function deliverReachability(_key: string, state: KubeReachability): void {
  broadcast('kube:reachability', state);
}

function checkSize(cols: number, rows: number): void {
  if (
    !Number.isInteger(cols) ||
    !Number.isInteger(rows) ||
    cols < 1 ||
    rows < 1 ||
    cols > 1000 ||
    rows > 1000
  ) {
    throw new Error('That is not a terminal size.');
  }
}

/**
 * The dialect the host names when an extension borrows a tunnel into a cluster (`ctx.tunnels.lease`). Its package need not
 * be installed, and then it has no capabilities to ask.
 */
const LEASE_DIALECT: DialectId = 'postgresql';

const canUseTunnel = (dialect: DialectId): boolean =>
  dialect === LEASE_DIALECT || getConnectionCapabilities(dialect).supportsSshTunnel;

/** An error the staged connection test files under "tunnel". */
function tunnelError(message: string): Error & { code: string } {
  return Object.assign(new Error(`Kubernetes tunnel: ${message}`), { code: 'KUBE_TUNNEL' });
}

// A database connection through a port-forward into a saved cluster: the cluster's own process listens on a
// private socket and the DB worker is handed only its path.
async function openKubeDbTunnel(config: ConnectionConfig): Promise<SocketTunnelHandle> {
  const spec = config.kubeTunnel;
  if (!spec?.clusterId) throw tunnelError('no cluster is chosen.');
  if (!canUseTunnel(config.dialect)) {
    throw tunnelError('this kind of database cannot be reached through a cluster.');
  }
  try {
    const userId = await requireUserId();
    await ensureOpen(userId, spec.clusterId);
    const { tunnelId, socketPath } = await kubeSessions.openTunnel(spec.clusterId, {
      namespace: spec.namespace,
      kind: spec.kind,
      name: spec.name,
      port: spec.port
    });
    return {
      socketPath,
      close: () => void kubeSessions.closeTunnel(spec.clusterId, tunnelId),
      problem: () => kubeSessions.tunnelProblem(spec.clusterId, tunnelId),
      state: () => {
        const state = kubeSessions.tunnelState(spec.clusterId, tunnelId);
        return state === 'closed'
          ? {
              kind: 'closed',
              message:
                'Kubernetes tunnel: the cluster this connection goes through is closed. Open the cluster again, then retry.'
            }
          : { kind: state };
      },
      lostMessage:
        'Kubernetes tunnel: the connection through the cluster was lost, so this database connection was closed. Connect again to reopen it.',
      errorCode: 'KUBE_TUNNEL'
    };
  } catch (err) {
    throw tunnelError(errorMessage(err));
  }
}

/** The Kubernetes database tunnel, registered with `ctx.tunnels`. */
export const kubeTunnelProvider: DbTunnelProvider = {
  id: 'kubernetes',
  label: 'Kubernetes tunnel',
  appliesTo: config => Boolean(config.kubeTunnel?.clusterId),
  ownsError: (code, message) => code === 'KUBE_TUNNEL' || /^Kubernetes tunnel\b/i.test(message),
  open: async config => ({ via: 'socket', handle: await openKubeDbTunnel(config) })
};

export function registerKubeHandlers({ handle }: ExtensionIpc): void {
  try {
    setManagedKubectlRoot(join(app.getPath('userData'), 'kubectl'));
  } catch {
    // tests or headless environment before app is ready
  }

  // A cluster's process that dies while forwards are open on this computer: open the cluster again once, and the
  // forwards come back on the ports they had (`connect` restores them). A forward must not just vanish.
  // `lastRescue` is when the cluster was last opened again (the end of that attempt, not its start: a slow connect must not
  // let a worker that dies at once be rescued again and again).
  const lastRescue = new Map<string, number>();
  const rescuing = new Set<string>();
  kubeSessions.setOnWorkerLost(id => {
    if (rescuing.has(id)) return;
    if (Date.now() - (lastRescue.get(id) ?? 0) < 10_000) {
      // It died again right after coming back: say so instead of looping.
      kubeSessions.noteForwardsLost(id, 'the connection stopped again right after it was opened.');
      return;
    }
    rescuing.add(id);
    void (async () => {
      try {
        await ensureOpen(await requireUserId(), id);
      } catch (err) {
        kubeSessions.noteForwardsLost(id, errorMessage(err));
      } finally {
        lastRescue.set(id, Date.now());
        rescuing.delete(id);
      }
    })();
  });

  handle('kube:detect-local', async () => {
    await requireUserId();
    return detectLocalKubeconfigs();
  });

  handle('kube:import-preview', async ({ source }) => {
    await requireUserId();
    if (source.type === 'content') {
      const doc = parseKubeconfig(source.content);
      const label = 'Pasted kubeconfig';
      const handleId = importSessions.put({ doc, fromFile: false, label });
      return {
        handle: handleId,
        sourceLabel: label,
        contexts: describeContexts(doc, { fromFile: false })
      };
    }
    const file = readKubeconfigFile(source.path);
    const doc = parseKubeconfig(file.text);
    const label = file.path.split(/[\\/]/).pop() ?? file.path;
    const handleId = importSessions.put({
      doc,
      fromFile: true,
      path: file.path,
      baseDir: file.baseDir,
      label
    });
    return {
      handle: handleId,
      sourceLabel: label,
      contexts: describeContexts(doc, { fromFile: true, baseDir: file.baseDir })
    };
  });

  handle('kube:list', async () => {
    const userId = await requireUserId();
    const rows = SealedConnectionStore.list(userId, { only: KUBE_CONNECTION_KIND });
    const secretKey = await secretKeyService.getSecretKey();
    const opened = secretKey
      ? await SealedConnectionStore.decryptAsync<KubeClusterFields>(
          userId,
          rows,
          secretKey,
          fields => isLocalOnlyCluster(fields)
        )
      : null;
    if (!opened) return rows.map(lockedCluster);

    const valid: KubeClusterConfig[] = [];
    const unreadable = [...opened.corrupt];
    for (const { row, fields } of opened.opened) {
      try {
        valid.push(toClusterConfig(row, fields));
      } catch (err) {
        log.error('could not read the saved kubeconfig', err, { clusterId: row.id });
        unreadable.push(row);
      }
    }
    return [...valid, ...unreadable.map(lockedCluster)];
  });

  handle('kube:add', async draft => {
    const userId = await requireUserId();
    await waitForRotation();
    const secretKey = await requireSecretKey();
    const built = buildCluster(draft, importSessions, undefined);
    const id = draft.id || randomUUID();
    const row = { id, name: draft.name.trim(), projects: draft.projects ?? [] };
    await SealedConnectionStore.insert(userId, secretKey, {
      id,
      name: row.name,
      kind: KUBE_CONNECTION_KIND,
      config: built.fields as unknown as Record<string, unknown>,
      projectIds: row.projects.map(p => p.id),
      localOnly: built.localOnly
    });
    if (draft.import) importSessions.drop(draft.import.handle);
    requestSync(500);
    return toClusterConfig(row, built.fields);
  });

  handle('kube:update', async draft => {
    const userId = await requireUserId();
    await waitForRotation();
    const secretKey = await requireSecretKey();
    const saved = requireClusterRow(userId, draft.id);
    const existing = await openFields(userId, secretKey, saved);
    const built = buildCluster(draft, importSessions, existing);
    const row = {
      id: draft.id,
      name: draft.name.trim(),
      projects: draft.projects ?? saved.projects ?? []
    };
    await SealedConnectionStore.update(userId, secretKey, {
      id: draft.id,
      name: row.name,
      kind: KUBE_CONNECTION_KIND,
      config: built.fields as unknown as Record<string, unknown>,
      projectIds: row.projects.map(p => p.id),
      localOnly: built.localOnly
    });
    // The switch lives in the worker that holds the credentials: a worker started under the old one must go.
    if (existing.readOnly !== built.fields.readOnly) kubeSessions.close(draft.id);
    // A shell started under the old switch or the old credentials must not outlive them.
    if (built.fields.readOnly || built.credentialsReplaced)
      terminalManager.closeForCluster(draft.id);
    if (built.credentialsReplaced) {
      // New credentials mean a new plugin may be named: nothing approved for the old ones carries
      // over, and a worker still holding the old ones must not outlive them.
      KubeExecTrustRepository.clearExcept(userId, draft.id, execOf(built.fields.kubeconfig)?.hash);
      kubeSessions.close(draft.id);
    }
    if (draft.import) importSessions.drop(draft.import.handle);
    requestSync(500);
    return toClusterConfig(row, built.fields);
  });

  handle('kube:remove', async ({ id }) => {
    const userId = await requireUserId();
    requireClusterRow(userId, id);
    terminalManager.closeForCluster(id);
    kubeSessions.close(id);
    await waitForRotation();
    SealedConnectionStore.remove(userId, id);
    requestSync(500);
  });

  // ── Reaching a cluster ────────────────────

  handle('kube:connect', async ({ id }) => {
    const userId = await requireUserId();
    return connect(userId, id);
  });

  handle('kube:test', async ({ id, import: imported }) => {
    const userId = await requireUserId();
    let kubeconfig: string;
    if (imported) {
      const session = importSessions.get(imported.handle);
      kubeconfig = buildMinimalConfig(session.doc, imported.contextName, {
        fromFile: session.fromFile,
        baseDir: session.baseDir
      }).yaml;
    } else {
      kubeconfig = (await prepareCluster(userId, id)).kubeconfig;
    }
    const exec = execOf(kubeconfig);
    if (!isExecTrusted(userId, id, exec)) return needsApproval(exec!);

    // A worker of its own, thrown away: an unsaved kubeconfig is never taken for a live connection.
    const key = `test:${randomUUID()}`;
    try {
      await kubeSessions.open(key, kubeconfig);
      return await kubeSessions.request(key, 'connect');
    } finally {
      kubeSessions.close(key);
    }
  });

  handle('kube:disconnect', async ({ id }) => {
    requireClusterRow(await requireUserId(), id);
    terminalManager.closeForCluster(id);
    kubeSessions.close(id);
  });

  handle('kube:trust-exec', async ({ id, hash, import: imported }) => {
    const userId = await requireUserId();
    let kubeconfig: string;
    if (imported) {
      const session = importSessions.get(imported.handle);
      kubeconfig = buildMinimalConfig(session.doc, imported.contextName, {
        fromFile: session.fromFile,
        baseDir: session.baseDir
      }).yaml;
    } else {
      kubeconfig = (await prepareCluster(userId, id)).kubeconfig;
    }
    const exec = execOf(kubeconfig);
    if (!exec || exec.hash !== hash) {
      throw new Error('That is not the credential plugin this cluster names. Review it again.');
    }
    KubeExecTrustRepository.trust(userId, id, exec.hash, exec.command);
  });

  // ── Reading a cluster ─────────────────────

  handle('kube:discover', async ({ id, refresh }) => {
    await ensureOpen(await requireUserId(), id);
    return kubeSessions.request(id, 'discover', { refresh });
  });

  handle('kube:namespaces', async ({ id }) => {
    await ensureOpen(await requireUserId(), id);
    return kubeSessions.request(id, 'namespaces');
  });

  handle(
    'kube:list-resources',
    async ({
      id,
      key,
      namespace,
      limit,
      continue: next,
      withObjects,
      labelSelector,
      fieldSelector
    }) => {
      await ensureOpen(await requireUserId(), id);
      checkLabelSelector(labelSelector);
      checkFieldSelector(fieldSelector);
      return kubeSessions.request(id, 'list', {
        key: { group: key.group, version: key.version, resource: key.resource },
        options: {
          namespace,
          limit,
          continue: next,
          withObjects,
          labelSelector,
          fieldSelector
        }
      });
    }
  );

  handle('kube:object', async ({ id, ref, format }) => {
    await ensureOpen(await requireUserId(), id);
    return kubeSessions.request(id, 'object', { ref, format });
  });

  handle('kube:reveal-secret', async ({ id, ref, key }) => {
    await ensureOpen(await requireUserId(), id);
    return kubeSessions.request(id, 'reveal', { ref, key });
  });

  // ── A local kubectl ───────────────────────

  handle('kube:kubectl-status', async ({ id }) => {
    const userId = await requireUserId();
    requireClusterRow(userId, id);
    const path = kubectlRunner.installed();
    return {
      installed: !!path,
      ...(path ? { path } : {}),
      enabled: KubeLocalFlagRepository.isSet(userId, id, 'kubectl')
    };
  });

  handle('kube:kubectl-enable', async ({ id, enabled }) => {
    const userId = await requireUserId();
    requireClusterRow(userId, id);
    // This device only: never part of the cluster row, so it does not sync to another device.
    KubeLocalFlagRepository.set(userId, id, 'kubectl', enabled === true);
  });

  handle('kube:kubectl-start', async ({ id, line, confirm }, event) => {
    const userId = await requireUserId();
    const row = requireClusterRow(userId, id);
    if (!KubeLocalFlagRepository.isSet(userId, id, 'kubectl')) {
      throw new Error(
        'The local kubectl is off for this cluster on this device. Turn it on first.'
      );
    }
    if (typeof line !== 'string' || line.length > 20_000) throw new Error('That is not a command.');
    const fields = await openFields(userId, await requireSecretKey(), row);
    const args = checkKubectl(splitCommandLine(line), { readOnly: !!fields.readOnly });
    const kubectlProblem = productionConfirmProblem('run kubectl', {
      environment: fields.environment,
      confirm,
      clusterName: row.name
    });
    if (kubectlProblem) throw new Error(kubectlProblem);
    const prepared = await prepareCluster(userId, id);
    // kubectl would run the cluster's credential plugin itself, so it must be one this device was told to trust.
    if (!isExecTrusted(userId, id, prepared.exec)) {
      throw new Error(
        'This cluster uses a credential plugin you have not approved on this device yet. Open its connection to review it.'
      );
    }
    const owner = event.sender;
    if (owner.isDestroyed()) throw new Error('The window that asked has closed.');
    watchOwner(owner);
    return { streamId: kubectlRunner.start(owner.id, id, prepared.kubeconfig, args) };
  });

  handle('kube:kubectl-stop', async ({ id, streamId }, event) => {
    requireClusterRow(await requireUserId(), id);
    kubectlRunner.stop(event.sender.id, streamId);
  });

  // ── Cluster terminal ──────────────────────

  handle('kube:terminal-status', async ({ id }) => {
    const userId = await requireUserId();
    const row = requireClusterRow(userId, id);
    const fields = await openFields(userId, await requireSecretKey(), row);
    return {
      enabled: KubeLocalFlagRepository.isSet(userId, id, 'terminal'),
      ...(fields.readOnly ? { refused: TERMINAL_READ_ONLY_MESSAGE } : {}),
      ...(fields.environment === 'production' ? { production: true } : {})
    };
  });

  handle('kube:terminal-enable', async ({ id, enabled }) => {
    const userId = await requireUserId();
    requireClusterRow(userId, id);
    // This device only: never part of the cluster row, so it does not sync to another device.
    KubeLocalFlagRepository.set(userId, id, 'terminal', enabled === true);
  });

  handle('kube:terminal-open', async ({ id, cols, rows, confirm }, event) => {
    const userId = await requireUserId();
    const row = requireClusterRow(userId, id);
    checkSize(cols, rows);
    const flagOn = KubeLocalFlagRepository.isSet(userId, id, 'terminal');
    const fields = await openFields(userId, await requireSecretKey(), row);
    const prepared = await prepareCluster(userId, id);
    const execTrusted = isExecTrusted(userId, id, prepared.exec);

    const problem = checkTerminalOpen({
      flagOn,
      readOnly: !!fields.readOnly,
      environment: fields.environment,
      clusterName: row.name,
      confirm,
      execTrusted
    });
    if (problem) throw new Error(problem);

    const owner = event.sender;
    if (owner.isDestroyed()) throw new Error('The window that asked has closed.');
    watchOwner(owner);

    let root = defaultManagedRoot();
    if (!root) {
      try {
        root = join(app.getPath('userData'), 'kubectl');
      } catch {
        // test environment
      }
    }
    const found = findKubectl();
    let extraPath: string | undefined;
    if (found && root) {
      const rel = relative(root, found);
      if (!rel.startsWith('..') && !isAbsolute(rel)) {
        extraPath = dirname(found);
      }
    }

    const streamId = await terminalManager.open(owner.id, id, row.name, prepared.kubeconfig, {
      cols,
      rows,
      extraPath
    });
    return { streamId };
  });

  handle('kube:kubectl-install-options', async () => {
    await requireUserId();
    const target = kubectlTarget(process.platform, process.arch);
    const commands = installCommands(process.platform, process.arch);
    let root = defaultManagedRoot();
    if (!root) {
      try {
        root = join(app.getPath('userData'), 'kubectl');
      } catch {
        // test environment
      }
    }
    const managed = root ? managedKubectlInfo(root) : undefined;
    return {
      platform: process.platform,
      arch: process.arch,
      supported: !!target,
      ...(target
        ? {}
        : {
            unsupportedReason: `kubectl download is not supported on ${process.platform} (${process.arch}).`
          }),
      commands,
      ...(managed ? { managed } : {})
    };
  });

  handle('kube:kubectl-install', async (_req, event) => {
    await requireUserId();
    const owner = event.sender;
    if (owner.isDestroyed()) throw new Error('The window that asked has closed.');
    watchOwner(owner);
    let root = defaultManagedRoot();
    if (!root) {
      try {
        root = join(app.getPath('userData'), 'kubectl');
      } catch {
        // test environment
      }
    }
    if (!root) throw new Error('Managed kubectl root is not configured.');
    const streamId = kubectlInstaller.start(owner.id, { root });
    return { streamId };
  });

  handle('kube:kubectl-install-cancel', async ({ streamId }, event) => {
    await requireUserId();
    kubectlInstaller.cancel(event.sender.id, streamId);
  });

  // ── Ports on this computer ────────────────

  handle('kube:forward-open', async ({ id, target, pairs }) => {
    const userId = await requireUserId();
    checkForward(target, pairs);
    await ensureOpen(userId, id);
    return kubeSessions.openForward(id, target, pairs);
  });

  handle('kube:forward-close', async ({ id, forwardId }) => {
    requireClusterRow(await requireUserId(), id);
    await kubeSessions.closeForward(id, forwardId);
  });

  handle('kube:forward-list', async ({ id }) => {
    requireClusterRow(await requireUserId(), id);
    return kubeSessions.listForwards(id);
  });

  handle('kube:forward-open-browser', async ({ id, forwardId, port }) => {
    requireClusterRow(await requireUserId(), id);
    // Only a port that one of this cluster's forwards is listening on: a page cannot ask for any address.
    const active = (await kubeSessions.listForwards(id)).find(f => f.forwardId === forwardId);
    if (!active?.pairs.some(pair => pair.local === port)) {
      throw new Error('That port is not being forwarded.');
    }
    await shell.openExternal(`http://127.0.0.1:${port}`);
  });

  handle('kube:forward-saved-list', async ({ id }) => {
    const userId = await requireUserId();
    requireClusterRow(userId, id);
    return KubeForwardRepository.list(userId, id);
  });

  handle('kube:forward-saved-save', async ({ id, forward }) => {
    const userId = await requireUserId();
    requireClusterRow(userId, id);
    const name = typeof forward?.name === 'string' ? forward.name.trim() : '';
    if (!name || name.length > 80)
      throw new Error('Give the forward a name of up to 80 characters.');
    checkForward(forward.target, forward.pairs);
    return KubeForwardRepository.save(userId, id, {
      id: forward.id,
      name,
      target: {
        namespace: forward.target.namespace,
        kind: forward.target.kind,
        name: forward.target.name
      },
      pairs: forward.pairs.map(pair => ({ local: pair.local, remote: pair.remote }))
    });
  });

  handle('kube:forward-saved-remove', async ({ id, forwardId }) => {
    const userId = await requireUserId();
    requireClusterRow(userId, id);
    KubeForwardRepository.remove(userId, id, forwardId);
  });

  handle('kube:helm-releases', async ({ id, namespace }) => {
    await ensureOpen(await requireUserId(), id);
    return kubeSessions.request(id, 'helm-releases', { namespace: namespace || undefined });
  });

  handle('kube:helm-release', async ({ id, namespace, name, revision }) => {
    await ensureOpen(await requireUserId(), id);
    return kubeSessions.request(id, 'helm-release', {
      namespace,
      name,
      revision: Number.isInteger(revision) ? revision : undefined
    });
  });

  handle('kube:metrics', async ({ id, kind, namespace }) => {
    await ensureOpen(await requireUserId(), id);
    return kubeSessions.request(id, 'metrics', { kind, namespace: namespace || undefined });
  });

  handle('kube:prom-range', async req => {
    assertTarget(req.target);
    assertProvider(req.provider);
    assertRange(req.range);
    assertPathPrefix(req.pathPrefix);
    await ensureOpen(await requireUserId(), req.id);
    // Only the fields we know, with the flags as real booleans: nothing else the page sent travels on.
    return kubeSessions.request(req.id, 'prom-range', {
      id: req.id,
      target: req.target,
      range: req.range,
      provider: req.provider,
      useHttps: req.useHttps === true,
      pathPrefix: req.pathPrefix,
      filterEmptyContainers: req.filterEmptyContainers === true
    });
  });

  handle('kube:prom-test', async req => {
    assertProvider(req.provider);
    assertPathPrefix(req.pathPrefix);
    await ensureOpen(await requireUserId(), req.id);
    return kubeSessions.request(req.id, 'prom-test', {
      id: req.id,
      provider: req.provider,
      useHttps: req.useHttps === true,
      pathPrefix: req.pathPrefix,
      filterEmptyContainers: req.filterEmptyContainers === true,
      redetect: req.redetect === true
    });
  });

  handle('kube:rbac-rules', async ({ id, namespace }) => {
    await ensureOpen(await requireUserId(), id);
    return kubeSessions.request(id, 'rbac-rules', { namespace: namespace ?? '' });
  });

  handle('kube:rbac-can', async ({ id, check }) => {
    await ensureOpen(await requireUserId(), id);
    return kubeSessions.request(id, 'rbac-can', { check });
  });

  handle('kube:rbac-who-can', async ({ id, check }) => {
    await ensureOpen(await requireUserId(), id);
    return kubeSessions.request(id, 'rbac-who-can', { check });
  });

  handle('kube:events', async ({ id, ref }) => {
    await ensureOpen(await requireUserId(), id);
    return kubeSessions.request(id, 'events', { ref });
  });

  handle(
    'kube:watch-start',
    async (
      { id, key, namespace, resourceVersion, name, withObject, labelSelector, fieldSelector },
      event
    ) => {
      await ensureOpen(await requireUserId(), id);
      if (name !== undefined) {
        if (labelSelector !== undefined || fieldSelector !== undefined) {
          throw new Error('A watch by name cannot take a label or field selector.');
        }
        if (
          typeof name !== 'string' ||
          name.length === 0 ||
          name.length > 253 ||
          [...name].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
        ) {
          throw new Error('That is not an object name.');
        }
      }
      checkLabelSelector(labelSelector);
      checkFieldSelector(fieldSelector);
      if (withObject !== undefined && typeof withObject !== 'boolean') {
        throw new Error('Invalid withObject flag.');
      }
      const owner = event.sender;
      // The window may have gone while the cluster was connecting.
      if (owner.isDestroyed()) throw new Error('The window that asked has closed.');
      watchOwner(owner);
      const watchId = await kubeSessions.watch(id, owner.id, {
        key: { group: key.group, version: key.version, resource: key.resource },
        namespace,
        resourceVersion,
        name,
        withObject,
        labelSelector,
        fieldSelector
      });
      return { watchId };
    }
  );

  handle('kube:logs-start', async ({ id, pod, options }, event) => {
    const userId = await requireUserId();
    checkStreamInput(pod, options.container);
    await ensureOpen(userId, id);
    const owner = event.sender;
    if (owner.isDestroyed()) throw new Error('The window that asked has closed.');
    watchOwner(owner);
    const tail = options.tailLines;
    const streamId = await kubeSessions.startStream(id, owner.id, {
      type: 'logs',
      pod: { namespace: pod.namespace, name: pod.name },
      options: {
        container: options.container,
        follow: !!options.follow,
        previous: !!options.previous,
        timestamps: !!options.timestamps,
        ...(tail && Number.isInteger(tail) && tail > 0
          ? { tailLines: Math.min(tail, 100_000) }
          : {}),
        ...(options.sinceSeconds && options.sinceSeconds > 0
          ? { sinceSeconds: Math.floor(options.sinceSeconds) }
          : {})
      }
    });
    return { streamId };
  });

  handle(
    'kube:logs-selector-start',
    async ({ id, namespace, labelSelector, container, options: given }, event) => {
      const options = given ?? ({} as NonNullable<typeof given>);
      const userId = await requireUserId();
      if (!/^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/.test(namespace ?? '')) {
        throw new Error('That is not a namespace.');
      }
      checkLabelSelector(labelSelector, { required: true });
      if (container !== undefined && !/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(container)) {
        throw new Error('Choose a container.');
      }
      await ensureOpen(userId, id);
      const owner = event.sender;
      if (owner.isDestroyed()) throw new Error('The window that asked has closed.');
      watchOwner(owner);
      const tail = options.tailLines;
      const streamId = await kubeSessions.startStream(id, owner.id, {
        type: 'logs-selector',
        namespace,
        labelSelector,
        ...(container ? { container } : {}),
        options: {
          follow: !!options.follow,
          previous: !!options.previous,
          timestamps: !!options.timestamps,
          ...(tail && Number.isInteger(tail) && tail > 0
            ? { tailLines: Math.min(tail, 100_000) }
            : {}),
          ...(options.sinceSeconds && options.sinceSeconds > 0
            ? { sinceSeconds: Math.floor(options.sinceSeconds) }
            : {})
        }
      });
      return { streamId };
    }
  );

  handle('kube:exec-start', async ({ id, pod, options, confirm }, event) => {
    const userId = await requireUserId();
    checkStreamInput(pod, options.container);
    checkSize(options.cols, options.rows);
    checkExecCommand(options.command);
    const row = requireClusterRow(userId, id);
    // A shell in production is typed for: the name of the cluster, so it cannot be done by a stray Enter.
    const fields = await openFields(userId, await requireSecretKey(), row);
    const shellProblem = productionConfirmProblem('open a shell', {
      environment: fields.environment,
      confirm,
      clusterName: row.name
    });
    if (shellProblem) throw new Error(shellProblem);
    await ensureOpen(userId, id);
    const owner = event.sender;
    if (owner.isDestroyed()) throw new Error('The window that asked has closed.');
    watchOwner(owner);
    const streamId = await kubeSessions.startStream(id, owner.id, {
      type: 'exec',
      pod: { namespace: pod.namespace, name: pod.name },
      options: {
        container: options.container,
        command: options.command,
        cols: options.cols,
        rows: options.rows
      }
    });
    return { streamId };
  });

  handle('kube:write', async ({ id, action, confirm, confirmName, progressId }, event) => {
    const userId = await requireUserId();
    checkWrite(action);
    if (progressId !== undefined && !/^[0-9a-f-]{8,64}$/i.test(progressId)) {
      throw new Error('That is not a progress id.');
    }
    const row = requireClusterRow(userId, id);
    // A Secret's values are the most sensitive thing here: its name is typed, on any cluster. A rollback is typed for
    // with the release's name, as a Secret key is with the Secret's; a preview is free.
    const nameProblem = nameConfirmationProblem(action, confirmName);
    if (nameProblem) throw new Error(nameProblem);
    // A change to a production cluster is typed for, except asking what a change would do.
    if (!isDryRunWrite(action)) {
      const fields = await openFields(userId, await requireSecretKey(), row);
      const productionProblem = productionConfirmProblem('confirm the change', {
        environment: fields.environment,
        confirm,
        clusterName: row.name
      });
      if (productionProblem) throw new Error(productionProblem);
    }
    await ensureOpen(userId, id);
    // A change that reports progress (a drain that waits) is stopped when the window that asked goes away.
    const owner = event.sender;
    if (progressId) {
      if (owner.isDestroyed()) throw new Error('The window that asked has closed.');
      watchOwner(owner);
    }
    return kubeSessions.write(id, owner.id, action, progressId);
  });

  handle('kube:stream-write', async ({ id, streamId, data }, event) => {
    requireClusterRow(await requireUserId(), id);
    if (terminalManager.ownsFor(id, streamId)) {
      terminalManager.write(event.sender.id, streamId, String(data));
      return;
    }
    await kubeSessions.writeStream(id, event.sender.id, streamId, String(data).slice(0, 1 << 20));
  });

  handle('kube:stream-resize', async ({ id, streamId, cols, rows }, event) => {
    requireClusterRow(await requireUserId(), id);
    if (terminalManager.ownsFor(id, streamId)) {
      checkSize(cols, rows);
      terminalManager.resize(event.sender.id, streamId, cols, rows);
      return;
    }
    checkSize(cols, rows);
    await kubeSessions.resizeStream(id, event.sender.id, streamId, cols, rows);
  });

  handle('kube:stream-stop', async ({ id, streamId }, event) => {
    requireClusterRow(await requireUserId(), id);
    if (terminalManager.ownsFor(id, streamId)) {
      terminalManager.stop(event.sender.id, streamId);
      return;
    }
    await kubeSessions.stopStream(id, event.sender.id, streamId);
    // The same call stops a local kubectl command: its id is a stream's, and only its own window may stop it.
    kubectlRunner.stop(event.sender.id, streamId);
  });

  handle('kube:index-run', async ({ id }) => {
    const userId = await requireUserId();
    requireClusterRow(userId, id);
    return runIndex(userId, id);
  });

  handle('kube:index-search', async ({ query, limit }) => {
    const userId = await requireUserId();
    return KubeIndexRepository.search(userId, query, Math.min(Math.max(limit ?? 50, 1), 200));
  });

  handle('kube:watch-stop', async ({ id, watchId }) => {
    requireClusterRow(await requireUserId(), id);
    await kubeSessions.unwatch(id, watchId);
  });

  kubeSessions.setDeliverReachability(deliverReachability);

  handle('kube:reachability-get', async ({ id }) => {
    requireClusterRow(await requireUserId(), id);
    return kubeSessions.getReachability(id);
  });

  handle('kube:visible', async ({ id, visible }, event) => {
    requireClusterRow(await requireUserId(), id);
    const owner = event.sender;
    if (!owner.isDestroyed()) watchOwner(owner);
    kubeSessions.setVisible(id, owner.id, visible);
  });
}
