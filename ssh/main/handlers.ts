import { shell } from 'electron';
import { randomUUID } from 'crypto';
import type { ExtensionIpc } from '@host/main/ipc';
// The `ssh:` channels this file registers, merged into IpcChannels.
import type {} from '../shared/ipc';
import {
  requestSync,
  requireUserId,
  secretKeyService,
  waitForRotation,
  SealedConnectionStore,
  type SealedConnectionRow
} from '@host/main/sealedConnections';
import { sshSessionManager } from './SshSessionManager';
import { KnownHostsRepository } from './KnownHostsRepository';
import { resolveKeyPath, toStoredKeyPath } from '@host/main/keyPath';
import { parseKnownHosts, parseSshConfig } from './openSshFiles';
import { readFile, stat } from 'fs/promises';
import { homedir, userInfo } from 'os';
import { join } from 'path';
import { clampSize } from '../shared/terminalSize';
import { SshHostLoadError } from '../shared/hostLoadError';
import { jumpChainIds, jumpChainOf, MAX_JUMPS, resolveJumps } from '../shared/jumpChain';
import { knownHostsKey } from './hostKeys';
import { tunnelProblem } from './dbTunnel';
import { isSshTunnelError } from './dbTunnelErrors';
import { isLoopbackHost } from '@shared/utils/localConnection';
import { errorMessage } from '@shared/utils/errors';
import { getConnectionCapabilities, type DbTunnelProvider } from '@host/main/dbTunnels';
import { SSH_CHANNEL_KINDS, SSH_CONNECTION_KIND, type SshHostConfig } from '@ext/ssh/shared/types';

function toHost(row: SealedConnectionRow, fields: Partial<SshHostConfig>): SshHostConfig {
  return {
    port: 22,
    user: '',
    host: '',
    ...fields,
    auth: { method: 'password', ...(fields.auth ?? {}) },
    id: row.id,
    name: row.name,
    kind: 'ssh',
    projects: row.projects
  } as SshHostConfig;
}

/**
 * Whether a host stays on this device (never synced). `ssh localhost` names a
 * different machine on every device, same as a loopback database. Through a
 * jump host it follows the jump host: `localhost` there is the jump host's own,
 * and a host reached through a jump host that never leaves this device can't
 * work anywhere else either.
 */
const localOnlyIn =
  (rows: SealedConnectionRow[]) =>
  (fields: Partial<SshHostConfig>): boolean =>
    fields.jumpHostId
      ? rows.find(r => r.id === fields.jumpHostId)?.isLocalOnly === 1
      : isLoopbackHost(fields.host);

/**
 * The host as it is stored: key path made home-relative so it resolves on
 * every synced device, and a password the user chose not to save dropped
 * rather than sealed.
 */
export function normalizeForStorage(config: SshHostConfig): SshHostConfig {
  const auth = { ...config.auth };
  if (auth.savePassword === false) delete auth.password;
  if (auth.privateKeyPath) auth.privateKeyPath = toStoredKeyPath(auth.privateKeyPath);
  if (!auth.privateKey?.trim()) delete auth.privateKey;
  if (!auth.passphrase) delete auth.passphrase;
  const { jump: _resolvedJump, ...rest } = config;

  const forwards = normalizeForwards(config.forwards);
  const usedLocalPorts = new Set<number>();
  if (forwards) {
    for (const f of forwards) {
      usedLocalPorts.add(f.localPort);
    }
  }

  const dynamicForwards = normalizeDynamicForwards(config.dynamicForwards, usedLocalPorts);
  const remoteForwards = normalizeRemoteForwards(config.remoteForwards);

  return {
    ...rest,
    kind: 'ssh',
    host: config.host.trim(),
    user: config.user.trim(),
    port: Number(config.port) || 22,
    auth,
    jumpHostId: config.jumpHostId || undefined,
    forwards,
    remoteForwards,
    dynamicForwards,
    decryptionRequired: undefined
  };
}

/** Forward rules as stored: complete, in range, one per local port. */
export function normalizeForwards(forwards: SshHostConfig['forwards']): SshHostConfig['forwards'] {
  if (!forwards?.length) return undefined;
  const seen = new Set<number>();
  const clean = forwards
    .map(f => ({
      id: f.id || randomUUID(),
      localPort: Number(f.localPort),
      remoteHost: String(f.remoteHost ?? '').trim(),
      remotePort: Number(f.remotePort)
    }))
    .filter(f => {
      const ok =
        Number.isInteger(f.localPort) &&
        f.localPort >= 1 &&
        f.localPort <= 65535 &&
        Number.isInteger(f.remotePort) &&
        f.remotePort >= 1 &&
        f.remotePort <= 65535 &&
        f.remoteHost !== '' &&
        !seen.has(f.localPort);
      if (ok) seen.add(f.localPort);
      return ok;
    });
  return clean.length ? clean : undefined;
}

export function normalizeRemoteForwards(
  remoteForwards: SshHostConfig['remoteForwards']
): SshHostConfig['remoteForwards'] {
  if (!remoteForwards?.length) return undefined;
  const seenBinds = new Set<string>();
  return remoteForwards.map((rf, idx) => {
    if (!rf || typeof rf !== 'object') {
      throw new Error(`Remote forward #${idx + 1} is invalid.`);
    }
    const remotePort = Number(rf.remotePort);
    if (!Number.isInteger(remotePort) || remotePort < 0 || remotePort > 65535) {
      throw new Error(
        `Remote forward #${idx + 1} remote port must be a number between 0 and 65535.`
      );
    }
    const targetPort = Number(rf.targetPort);
    if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
      throw new Error(
        `Remote forward #${idx + 1} target port must be a number between 1 and 65535.`
      );
    }
    let targetHost = String(rf.targetHost ?? '').trim();
    if (!targetHost) {
      throw new Error(`Remote forward #${idx + 1} target host is required.`);
    }
    const bracketed = targetHost.match(/^\[(.+)\]$/);
    if (bracketed) {
      targetHost = bracketed[1].trim();
    }
    const remoteBindAddress =
      rf.remoteBindAddress !== undefined ? String(rf.remoteBindAddress).trim() : undefined;
    const allowNonLoopbackTarget = rf.allowNonLoopbackTarget === true;
    if (!isLoopbackHost(targetHost) && !allowNonLoopbackTarget) {
      throw new Error(
        `Remote forward #${idx + 1} targets ${targetHost}, which is not on this computer. ` +
          'Confirm it explicitly: the remote machine will be able to reach that address.'
      );
    }

    // Port 0 asks the server for a free port each time, so only fixed ports can collide.
    if (remotePort !== 0) {
      const key = `${remoteBindAddress || '127.0.0.1'}:${remotePort}`;
      if (seenBinds.has(key)) {
        throw new Error(
          `Remote forward #${idx + 1} binds port ${remotePort} on ${remoteBindAddress || '127.0.0.1'}, which another remote forward already uses.`
        );
      }
      seenBinds.add(key);
    }

    return {
      id: rf.id?.trim() || randomUUID(),
      remotePort,
      ...(remoteBindAddress ? { remoteBindAddress } : {}),
      targetHost,
      targetPort,
      ...(allowNonLoopbackTarget ? { allowNonLoopbackTarget: true } : {})
    };
  });
}

export function normalizeDynamicForwards(
  dynamicForwards: SshHostConfig['dynamicForwards'],
  usedLocalPorts?: Set<number>
): SshHostConfig['dynamicForwards'] {
  if (!dynamicForwards?.length) return undefined;
  const seen = usedLocalPorts ?? new Set<number>();
  return dynamicForwards.map((df, idx) => {
    if (!df || typeof df !== 'object') {
      throw new Error(`Dynamic forward #${idx + 1} is invalid.`);
    }
    const localPort = Number(df.localPort);
    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
      throw new Error(
        `Dynamic forward #${idx + 1} local port must be a number between 1 and 65535.`
      );
    }
    if (seen.has(localPort)) {
      throw new Error(`Port ${localPort} is used by more than one local or dynamic forward.`);
    }
    seen.add(localPort);
    return {
      id: df.id?.trim() || randomUUID(),
      localPort
    };
  });
}

async function requireSecretKey(): Promise<string> {
  const secretKey = await secretKeyService.getSecretKey();
  if (!secretKey) throw new SshHostLoadError('locked', 'Unlock your master secret key first.');
  return secretKey;
}

/**
 * One saved host, decrypted, with its jump host chain resolved into `jump`
 * (ProxyJump). Refuses a chain that loops back on itself, or runs longer than
 * {@link MAX_JUMPS}.
 */
export async function loadHost(hostId: string): Promise<SshHostConfig> {
  const userId = await requireUserId();
  const secretKey = await requireSecretKey();
  const rows = SealedConnectionStore.list(userId, { only: SSH_CONNECTION_KIND });
  // Only the requested host and its jump chain are opened: each row costs a key derivation, and
  // a connect must not pay for every host the user has saved.
  const openedMap = new Map<string, SshHostConfig>();
  const unreadable = new Set<string>();
  let nextId: string | undefined = hostId;
  for (let hops = 0; nextId && hops <= MAX_JUMPS + 1 && !openedMap.has(nextId); hops++) {
    const row = rows.find(r => r.id === nextId);
    if (!row) break;
    const res = await SealedConnectionStore.decryptAsync(
      userId,
      [row],
      secretKey,
      localOnlyIn(rows)
    );
    const one = res?.opened[0];
    if (!one) {
      unreadable.add(row.id);
      break;
    }
    const resolved = toHost(one.row, one.fields);
    openedMap.set(row.id, resolved);
    nextId = resolved.jumpHostId;
  }
  const open = (id: string): SshHostConfig | null => {
    if (unreadable.has(id)) {
      throw new SshHostLoadError('locked', 'Your master secret key cannot open this SSH host.');
    }
    return openedMap.get(id) ?? null;
  };
  const host = open(hostId);
  if (!host) throw new SshHostLoadError('not-found', 'This SSH host no longer exists.');
  return resolveJumps(host, open);
}

/**
 * Refuse ids that aren't this user's SSH hosts. Rows of every kind share the
 * table, and an update rewrites the kind column — without this, a stray
 * database-connection id would be silently turned into an SSH host.
 */
function requireSshRow(userId: string, id: string): void {
  const isSsh = SealedConnectionStore.list(userId, { only: SSH_CONNECTION_KIND }).some(
    r => r.id === id
  );
  if (!isSsh) throw new Error('This SSH host no longer exists.');
}

export function validate(config: SshHostConfig): void {
  if (config.jumpHostId && config.jumpHostId === config.id) {
    throw new Error('A host cannot be its own jump host.');
  }
  if (!config.name?.trim()) throw new Error('Give the host a name.');
  if (!config.host?.trim()) throw new Error('Enter the host to connect to.');
  if (!config.user?.trim()) throw new Error('Enter the user name to log in as.');
  const port = Number(config.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('The port must be a number between 1 and 65535.');
  }
  const forwards = normalizeForwards(config.forwards);
  const usedLocalPorts = new Set<number>();
  if (forwards) {
    for (const f of forwards) {
      usedLocalPorts.add(f.localPort);
    }
  }
  normalizeDynamicForwards(config.dynamicForwards, usedLocalPorts);
  normalizeRemoteForwards(config.remoteForwards);
}

/**
 * Database connections through a saved SSH host. The DB worker dials the chain itself (`dbTunnelOpener.ts`), so main
 * resolves the host (with its jump chain) and the keys this device trusts for each hop, and hands them over.
 */
export const sshTunnelProvider: DbTunnelProvider = {
  id: 'ssh',
  label: 'SSH tunnel',
  appliesTo: config => Boolean(config.sshTunnel?.hostId),
  ownsError: isSshTunnelError,
  async open(config) {
    const caps = getConnectionCapabilities(config.dialect);
    if (!caps.supportsSshTunnel) {
      throw new Error('SSH tunnels work for PostgreSQL, MySQL, and SQL Server connections.');
    }
    const hostId = config.sshTunnel?.hostId;
    if (!hostId) throw new Error('SSH tunnel: no SSH host is chosen.');
    const host = await loadHost(hostId).catch((err: unknown) => {
      throw new Error(`SSH tunnel: ${errorMessage(err)}`);
    });
    const chain = [...jumpChainOf(host), host];
    const known: Record<string, ReturnType<typeof KnownHostsRepository.lookup>> = {};
    for (const hop of chain) {
      known[knownHostsKey(hop.host, hop.port || 22)] = KnownHostsRepository.lookup(
        hop.host,
        hop.port || 22
      );
    }
    const port = Number(config.port) || caps.defaultPort;
    if (port === null || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid database port: ${config.port}`);
    }
    if (!config.host?.trim())
      throw new Error('Enter the database host (as seen from the SSH host).');
    return { via: 'worker', spec: { chain, known, target: { host: config.host.trim(), port } } };
  }
};

export function registerSshHandlers({ handle }: ExtensionIpc): void {
  handle('ssh:tunnel-check', async ({ hostId }) => {
    const host = await loadHost(hostId).catch((err: Error) => err);
    if (host instanceof Error) return { ok: false, problem: host.message };
    const chain = [...jumpChainOf(host), host];
    const known: Record<string, ReturnType<typeof KnownHostsRepository.lookup>> = {};
    for (const hop of chain) {
      known[knownHostsKey(hop.host, hop.port || 22)] = KnownHostsRepository.lookup(
        hop.host,
        hop.port || 22
      );
    }
    const problem = await tunnelProblem(chain, known);
    return problem ? { ok: false, problem } : { ok: true };
  });

  handle('ssh:list', async () => {
    const userId = await requireUserId();
    const rows = SealedConnectionStore.list(userId, { only: SSH_CONNECTION_KIND });
    const secretKey = await secretKeyService.getSecretKey();
    const opened = secretKey
      ? await SealedConnectionStore.decryptAsync(userId, rows, secretKey, localOnlyIn(rows))
      : null;
    if (!opened) {
      return rows.map(
        row =>
          ({
            id: row.id,
            name: row.name,
            kind: 'ssh',
            host: '',
            port: 22,
            user: '',
            auth: { method: 'password' },
            projects: row.projects,
            decryptionRequired: true
          }) satisfies SshHostConfig
      );
    }
    const valid = opened.opened.map(({ row, fields }) => toHost(row, fields));
    const corrupt = opened.corrupt.map(
      row =>
        ({
          id: row.id,
          name: row.name,
          kind: 'ssh',
          host: '',
          port: 22,
          user: '',
          auth: { method: 'password' },
          projects: row.projects,
          decryptionRequired: true
        }) satisfies SshHostConfig
    );
    return [...valid, ...corrupt];
  });

  handle('ssh:add', async config => {
    validate(config);
    const userId = await requireUserId();
    await waitForRotation();
    const secretKey = await requireSecretKey();
    const host = normalizeForStorage({ ...config, id: config.id || randomUUID() });
    await SealedConnectionStore.insert(userId, secretKey, {
      id: host.id,
      name: host.name.trim(),
      kind: SSH_CONNECTION_KIND,
      config: host,
      projectIds: (host.projects ?? []).map(p => p.id),
      localOnly: localOnlyIn(SealedConnectionStore.list(userId, { only: SSH_CONNECTION_KIND }))(
        host
      )
    });
    requestSync(500);
    return host;
  });

  handle('ssh:update', async config => {
    validate(config);
    const userId = await requireUserId();
    await waitForRotation();
    const secretKey = await requireSecretKey();
    requireSshRow(userId, config.id);
    const host = normalizeForStorage(config);
    // A live connection keeps the settings it dialed with; edits apply on the next connect.
    await SealedConnectionStore.update(userId, secretKey, {
      id: host.id,
      name: host.name.trim(),
      kind: SSH_CONNECTION_KIND,
      config: host,
      projectIds: (host.projects ?? []).map(p => p.id),
      localOnly: localOnlyIn(SealedConnectionStore.list(userId, { only: SSH_CONNECTION_KIND }))(
        host
      )
    });
    requestSync(500);
    return host;
  });

  handle('ssh:remove', async ({ id }) => {
    const userId = await requireUserId();
    requireSshRow(userId, id);
    sshSessionManager.closeHost(id);
    await waitForRotation();
    SealedConnectionStore.remove(userId, id);
    requestSync(500);
  });

  handle('ssh:test', async (config, event) => {
    await requireUserId();
    validate(config);
    const host = normalizeForStorage({ ...config, id: config.id || randomUUID() });
    // The unsaved config's jump host is a saved one: resolve it the same way.
    if (host.jumpHostId) {
      const jump = await loadHost(host.jumpHostId);
      if (jump.id === host.id || jumpChainIds(jump).includes(host.id)) {
        throw new Error(`${host.name}'s jump hosts lead back to itself.`);
      }
      if (jumpChainIds(jump).length + 1 > MAX_JUMPS) {
        throw new Error(`${host.name} goes through more than ${MAX_JUMPS} jump hosts.`);
      }
      host.jump = jump;
    }
    const sessionId = sshSessionManager.openSession(host, event.sender, {
      kind: 'terminal',
      cols: 80,
      rows: 24,
      testOnly: true
    });
    return { sessionId };
  });

  handle('ssh:open-session', async ({ hostId, kind, cols, rows, intervalSec, cwd }, event) => {
    if (!SSH_CHANNEL_KINDS.includes(kind)) throw new Error(`Unknown SSH session kind: ${kind}`);
    const host = await loadHost(hostId);
    const size = clampSize(cols ?? 80, rows ?? 24);
    return {
      sessionId: sshSessionManager.openSession(host, event.sender, {
        kind,
        ...size,
        intervalSec,
        cwd: typeof cwd === 'string' ? cwd : undefined
      })
    };
  });

  handle('ssh:attach', async ({ sessionId }, event) => {
    return sshSessionManager.attach(sessionId, event.sender);
  });

  handle('ssh:close-session', async ({ sessionId }) => {
    sshSessionManager.closeSession(sessionId);
  });

  handle('ssh:known-hosts-list', async () => {
    await requireUserId();
    return [...KnownHostsRepository.list(), ...KnownHostsRepository.listRevoked()];
  });

  handle('ssh:known-hosts-remove', async ({ host, port, keyType }) => {
    await requireUserId();
    return KnownHostsRepository.remove(host, port, keyType);
  });

  handle('ssh:known-hosts-import', async () => {
    const userId = await requireUserId();
    let text: string;
    try {
      text = await readFile(join(homedir(), '.ssh', 'known_hosts'), 'utf8');
    } catch {
      return {
        found: false,
        imported: 0,
        alreadyTrusted: 0,
        conflicts: 0,
        hashedUnmatched: 0,
        revoked: 0,
        skipped: 0
      };
    }
    // Hashed names can only be checked against hosts we know; locked hosts
    // (no master key) simply contribute none.
    const secretKey = await secretKeyService.getSecretKey();
    const rows = SealedConnectionStore.list(userId, { only: SSH_CONNECTION_KIND });
    const opened = secretKey
      ? await SealedConnectionStore.decryptAsync(userId, rows, secretKey, localOnlyIn(rows))
      : null;
    const candidates = (opened?.opened ?? []).map(({ fields }) => ({
      host: String(fields.host ?? ''),
      port: Number(fields.port) || 22
    }));
    // Also the hosts ~/.ssh/config names — the file known_hosts was written
    // for — so hashed entries match even before those hosts are imported.
    try {
      const configText = await readFile(join(homedir(), '.ssh', 'config'), 'utf8');
      for (const h of parseSshConfig(configText)) {
        candidates.push({ host: h.host, port: h.port });
        if (h.alias !== h.host) candidates.push({ host: h.alias, port: h.port });
      }
    } catch {
      // No config: saved hosts only.
    }

    const parsed = parseKnownHosts(text, candidates);
    // The file's revocations replace the list: lifting one is removing its
    // @revoked line and importing again.
    KnownHostsRepository.setRevoked(parsed.revoked);
    const revokedKeys = new Set(parsed.revoked.map(k => k.keyBase64));
    let imported = 0;
    let alreadyTrusted = 0;
    let conflicts = 0;
    for (const entry of parsed.entries) {
      if (revokedKeys.has(entry.keyBase64)) continue;
      const existing = KnownHostsRepository.lookup(entry.host, entry.port).find(
        k => k.keyType === entry.keyType
      );
      if (!existing) {
        KnownHostsRepository.save(entry);
        imported++;
      } else if (existing.keyBase64 === entry.keyBase64) {
        alreadyTrusted++;
      } else {
        conflicts++;
      }
    }
    return {
      found: true,
      imported,
      alreadyTrusted,
      conflicts,
      hashedUnmatched: parsed.hashedUnmatched,
      revoked: parsed.revoked.length,
      skipped: parsed.skipped
    };
  });

  handle('ssh:config-scan', async () => {
    await requireUserId();
    let text: string;
    try {
      text = await readFile(join(homedir(), '.ssh', 'config'), 'utf8');
    } catch {
      return { found: false, hosts: [] };
    }
    // OpenSSH's own fallback when no IdentityFile is set: the first default key present.
    let defaultKey: string | undefined;
    for (const name of ['id_ed25519', 'id_ecdsa', 'id_rsa']) {
      const path = join(homedir(), '.ssh', name);
      if (
        await stat(path).then(
          s => s.isFile(),
          () => false
        )
      ) {
        defaultKey = toStoredKeyPath(path);
        break;
      }
    }
    // OpenSSH logs in as the local user when a host names none.
    let localUser = '';
    try {
      localUser = userInfo().username;
    } catch {
      // No passwd entry (containers): leave it for the user to fill in.
    }
    const hosts = parseSshConfig(text).map(h => ({
      ...h,
      user: h.user ?? localUser,
      identityFile: h.identityFile ? toStoredKeyPath(resolveKeyPath(h.identityFile)) : defaultKey
    }));
    return { found: true, hosts };
  });

  handle('ssh:open-link', async ({ url }) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('Not a valid link.');
    }
    // Terminal output is remote-controlled text: only ever hand the OS a web
    // link, never file:, javascript: or a custom scheme a program printed.
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Only http and https links can be opened from a terminal.');
    }
    await shell.openExternal(parsed.toString());
  });
}
