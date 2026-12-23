// ──────────────────────────────────────────────
// Sections of an SSH host.
// ──────────────────────────────────────────────

import { useMemo } from 'react';
import { ClipboardPaste, Database, Plus, X } from 'lucide-react';
import {
  SSH_HOST_DEFAULTS,
  type SshAuthMethod,
  type SshDynamicForward,
  type SshHostConfig,
  type SshPortForward,
  type SshRemoteForward
} from '@ext/ssh/shared/types';
import { isLoopbackHost } from '@shared/utils/localConnection';
import { readLocalFile } from '@host/renderer/files';
import {
  connectionsTunnelledThrough,
  useConnectionsTunnelledThrough,
  type TunnelMatch
} from '@host/renderer/query';
import { hostDialogs } from '@host/renderer/uiState';
import { useInSelectedWorkspace } from '@host/renderer/workspaceScope';
import { useSshStore } from '../ssh.store';
import { Button, Checkbox, Input, SegmentedControl, Select } from '@host/renderer/ui';
import { parseSsh } from './parseSsh';
import type { SshDraft } from './sshDraft';
import {
  browseForFile,
  FieldWithButton,
  Note,
  OptionalNumberInput,
  Row,
  SectionHeading,
  type DialogContext,
  type SectionProps
} from '@host/renderer/connectionDialog';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('connection-ssh');

type Props = SectionProps<SshDraft>;

/**
 * Hosts this one may connect through: any other saved host whose own chain of
 * jump hosts doesn't lead back here (that would loop forever).
 */
export function jumpCandidates(hosts: SshHostConfig[], hostId: string | undefined) {
  const byId = new Map(hosts.map(h => [h.id, h]));
  const reachesSelf = (h: SshHostConfig) => {
    const seen = new Set<string>();
    for (let hop: SshHostConfig | undefined = h; hop; hop = byId.get(hop.jumpHostId ?? '')) {
      if (hop.id === hostId || seen.has(hop.id)) return true;
      seen.add(hop.id);
    }
    return false;
  };
  return hosts.filter(h => !hostId || !reachesSelf(h));
}

/** The hosts to offer as a jump host: the selected workspace's, plus the one already chosen. */
function useScopedHostsKeeping(chosen: string | undefined): SshHostConfig[] {
  const hosts = useSshStore(s => s.hosts);
  const inWorkspace = useInSelectedWorkspace();
  return useMemo(
    () => hosts.filter(h => h.id === chosen || inWorkspace(h.projects)),
    [hosts, inWorkspace, chosen]
  );
}

// ── Connection ──────────────────────────────────

export function SshConnectionSection({ draft, patch, errors }: Props) {
  const pasteCommand = async () => {
    const text = await hostDialogs.prompt({
      title: 'Paste an ssh command',
      message: 'Fills in the host, port, user and key file from an ssh command or ssh:// URI.',
      promptPlaceholder: 'ssh -p 2222 -i ~/.ssh/id_ed25519 deploy@bastion.example.com',
      confirmText: 'Fill in'
    });
    if (!text) return;
    const detected = parseSsh(text);
    if (!detected) {
      await hostDialogs.alert({
        title: "That isn't an ssh command",
        message: 'Paste something like ssh user@host -p 22, or ssh://user@host:22.'
      });
      return;
    }
    patch(detected);
  };

  return (
    <div className="flex flex-col gap-3">
      <SectionHeading
        title="Connection"
        actions={
          <Button type="button" variant="ghost" size="sm" onClick={pasteCommand}>
            <ClipboardPaste size={13} /> Paste ssh command
          </Button>
        }
      />
      <Row>
        <div className="flex-3">
          <Input
            label="Host"
            value={draft.host}
            onChange={e => patch({ host: e.target.value })}
            placeholder="server.example.com"
            error={errors.host}
            autoFocus
          />
        </div>
        <div className="flex-1">
          <Input
            label="Port"
            type="number"
            value={draft.port || ''}
            onChange={e => patch({ port: parseInt(e.target.value, 10) || 0 })}
            error={errors.port}
          />
        </div>
      </Row>
      <Row>
        <div className="flex-1">
          <Input
            label="User"
            value={draft.user}
            onChange={e => patch({ user: e.target.value })}
            placeholder="root"
            error={errors.user}
          />
        </div>
        <div className="flex-1">
          <OptionalNumberInput
            label="Keep-alive (seconds)"
            value={draft.keepaliveIntervalSec}
            onChange={v => patch({ keepaliveIntervalSec: v })}
            placeholder={`${SSH_HOST_DEFAULTS.keepaliveIntervalSec} (default)`}
            hint="0 turns keep-alives off."
            error={errors.keepaliveIntervalSec}
          />
        </div>
      </Row>
      <Checkbox
        label="Allow legacy SHA-1 algorithms (old devices only)"
        checked={!!draft.legacyAlgorithms}
        onChange={e => patch({ legacyAlgorithms: e.target.checked || undefined })}
      />
      {draft.legacyAlgorithms && (
        <Note tone="warning">
          Lets this host use ssh-rsa host keys, HMAC-SHA1 and SHA-1 key exchange, which OpenSSH
          turned off by default in 2021. Use it only for an appliance that speaks nothing newer.
        </Note>
      )}
    </div>
  );
}

// ── Authentication ──────────────────────────────

const AUTH_OPTIONS: Array<{ value: SshAuthMethod; label: string }> = [
  { value: 'password', label: 'Password' },
  { value: 'privateKey', label: 'Private key' },
  { value: 'agent', label: 'SSH agent' },
  { value: 'keyboardInteractive', label: 'One-time codes' }
];

export function SshAuthSection({ draft, patch, errors }: Props) {
  const auth = draft.auth;
  const setAuth = (p: Partial<SshDraft['auth']>) => patch({ auth: { ...auth, ...p } });
  const storesKey = auth.privateKey !== undefined;

  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Authentication" />
      <SegmentedControl
        label="Method"
        value={auth.method}
        onChange={method => setAuth({ method })}
        options={AUTH_OPTIONS}
      />

      {auth.method === 'password' && (
        <>
          <Input
            label="Password"
            type="password"
            value={auth.password ?? ''}
            onChange={e => setAuth({ password: e.target.value })}
            disabled={auth.savePassword === false}
            placeholder={auth.savePassword === false ? 'Asked for on each connect' : ''}
          />
          <Checkbox
            label="Ask for the password every time I connect"
            checked={auth.savePassword === false}
            onChange={e =>
              setAuth({
                savePassword: !e.target.checked,
                password: e.target.checked ? undefined : auth.password
              })
            }
          />
        </>
      )}

      {auth.method === 'privateKey' && (
        <>
          <SegmentedControl
            label="Key"
            value={storesKey ? 'stored' : 'file'}
            onChange={v =>
              setAuth(
                v === 'stored'
                  ? { privateKey: auth.privateKey ?? '', privateKeyPath: undefined }
                  : { privateKey: undefined }
              )
            }
            options={[
              { value: 'file', label: 'Key file on this device' },
              { value: 'stored', label: 'Store the key in Darang' }
            ]}
          />
          {storesKey ? (
            <>
              <Note tone="warning">
                The private key is encrypted with your master secret key and synced to Darang
                Server, so it&apos;s available on your other devices. Darang Server can&apos;t read
                it, but prefer a key file if keys must never leave this machine.
              </Note>
              <Input
                label="Private key"
                multiline
                rows={5}
                value={auth.privateKey ?? ''}
                onChange={e => setAuth({ privateKey: e.target.value })}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                className="font-mono text-xs"
                spellCheck={false}
                error={errors.privateKey}
              />
              <Button
                type="button"
                size="sm"
                className="self-start"
                onClick={async () => {
                  const path = await browseForFile();
                  if (!path) return;
                  try {
                    setAuth({ privateKey: await readLocalFile(path) });
                  } catch (err) {
                    log.error('Failed to read the key file', err);
                  }
                }}
              >
                Import from file…
              </Button>
            </>
          ) : (
            <FieldWithButton
              hint="Paths in your home folder are saved as ~/… so they work on your other devices."
              error={errors.privateKeyPath}
              field={
                <Input
                  label="Key file"
                  value={auth.privateKeyPath ?? ''}
                  onChange={e => setAuth({ privateKeyPath: e.target.value })}
                  placeholder="~/.ssh/id_ed25519"
                  aria-invalid={errors.privateKeyPath ? true : undefined}
                  className={`font-mono text-xs ${errors.privateKeyPath ? 'border-error' : ''}`}
                  spellCheck={false}
                />
              }
              button={
                <Button
                  type="button"
                  onClick={async () => {
                    const path = await browseForFile();
                    if (path) setAuth({ privateKeyPath: path });
                  }}
                >
                  Browse…
                </Button>
              }
            />
          )}
          <Input
            label="Passphrase"
            type="password"
            value={auth.passphrase ?? ''}
            onChange={e => setAuth({ passphrase: e.target.value || undefined })}
            placeholder="Asked for when the key needs one"
          />
          {storesKey && auth.passphrase && (
            <Note tone="warning">
              A passphrase saved with a stored key sits in the same encrypted record as the key, so
              it protects nothing. Leave it empty to be asked for it when you connect.
            </Note>
          )}
        </>
      )}

      {auth.method === 'agent' && (
        <Note>
          Uses the keys loaded in your running SSH agent (SSH_AUTH_SOCK, or the OpenSSH agent on
          Windows). Nothing secret is stored in Darang.
        </Note>
      )}

      {auth.method === 'keyboardInteractive' && (
        <Note>
          The server asks its own questions, such as a password or a one-time code, each time you
          connect.
        </Note>
      )}
    </div>
  );
}

export const authSummary = (draft: SshDraft) =>
  ({
    password: draft.auth.savePassword === false ? 'ask' : 'password',
    privateKey: draft.auth.privateKey !== undefined ? 'stored key' : 'key file',
    agent: 'agent',
    keyboardInteractive: 'codes'
  })[draft.auth.method];

// ── Jump host ───────────────────────────────────

export function SshJumpSection({ draft, patch, ctx }: Props) {
  const hosts = useScopedHostsKeeping(draft.jumpHostId);
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Jump host" />
      <Select
        label="Connect through"
        value={draft.jumpHostId ?? ''}
        placeholder="Directly"
        onChange={e => patch({ jumpHostId: e.target.value || undefined })}
        options={[
          { value: '', label: 'Directly' },
          ...jumpCandidates(hosts, ctx.configId).map(h => ({
            value: h.id,
            label: `${h.name} (${h.user}@${h.host})`
          }))
        ]}
        hint="Like OpenSSH's ProxyJump: log in there first, then on to this host. Hosts that would loop back here aren't offered."
      />
    </div>
  );
}

export const jumpSummary = (draft: SshDraft) =>
  draft.jumpHostId
    ? (useSshStore.getState().hosts.find(h => h.id === draft.jumpHostId)?.name ?? 'jump')
    : 'direct';

// ── Port forwards ───────────────────────────────

export function SshForwardsSection({ draft, patch, errors }: Props) {
  const forwards = draft.forwards ?? [];
  const setForwards = (next: SshPortForward[]) =>
    patch({ forwards: next.length ? next : undefined });
  const updateForward = (id: string, p: Partial<SshPortForward>) =>
    setForwards(forwards.map(f => (f.id === id ? { ...f, ...p } : f)));

  const remoteForwards = draft.remoteForwards ?? [];
  const setRemote = (next: SshRemoteForward[]) =>
    patch({ remoteForwards: next.length ? next : undefined });
  const updateRemote = (id: string, p: Partial<SshRemoteForward>) =>
    setRemote(remoteForwards.map(rf => (rf.id === id ? { ...rf, ...p } : rf)));

  const dynamicForwards = draft.dynamicForwards ?? [];
  const setDynamic = (next: SshDynamicForward[]) =>
    patch({ dynamicForwards: next.length ? next : undefined });
  const updateDynamic = (id: string, p: Partial<SshDynamicForward>) =>
    setDynamic(dynamicForwards.map(df => (df.id === id ? { ...df, ...p } : df)));

  const port = (value: string) => {
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? n : 0;
  };

  const portOrNaN = (value: string) => {
    if (value.trim() === '') return NaN;
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? n : NaN;
  };

  return (
    <div className="flex flex-col gap-6">
      {/* ── Local forwards (-L) ── */}
      <div className="flex flex-col gap-3">
        <SectionHeading
          title="Local forwards (-L)"
          actions={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() =>
                setForwards([
                  ...forwards,
                  { id: crypto.randomUUID(), localPort: 0, remoteHost: '', remotePort: 0 }
                ])
              }
            >
              <Plus size={13} /> Add forward
            </Button>
          }
        />
        {forwards.length === 0 && (
          <div className="border-border-subtle text-text-muted rounded-md border border-dashed p-4 text-center text-xs">
            No local forwards. Add one to reach a port behind this host, like ssh -L.
          </div>
        )}
        {forwards.map(f => (
          <div key={f.id} className="flex items-center gap-2">
            <span className="text-text-muted text-xs">127.0.0.1:</span>
            <div className="w-24">
              <Input
                size="sm"
                type="number"
                aria-label="Local port"
                placeholder="5433"
                value={f.localPort || ''}
                onChange={e => updateForward(f.id, { localPort: port(e.target.value) })}
              />
            </div>
            <span className="text-text-muted text-xs">→</span>
            <div className="min-w-0 flex-1">
              <Input
                size="sm"
                aria-label="Remote host"
                placeholder="db.internal"
                value={f.remoteHost}
                onChange={e => updateForward(f.id, { remoteHost: e.target.value })}
              />
            </div>
            <span className="text-text-muted text-xs">:</span>
            <div className="w-24">
              <Input
                size="sm"
                type="number"
                aria-label="Remote port"
                placeholder="5432"
                value={f.remotePort || ''}
                onChange={e => updateForward(f.id, { remotePort: port(e.target.value) })}
              />
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              title="Remove this forward"
              aria-label="Remove this forward"
              onClick={() => setForwards(forwards.filter(x => x.id !== f.id))}
            >
              <X size={14} />
            </Button>
          </div>
        ))}
        <span className="field__hint">
          Open while any terminal to this host is. Always bound to 127.0.0.1, never to the rest of
          the network.
        </span>
      </div>

      {/* ── Remote forwards (-R) ── */}
      <div className="flex flex-col gap-3">
        <SectionHeading
          title="Remote forwards (-R)"
          actions={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() =>
                setRemote([
                  ...remoteForwards,
                  {
                    id: crypto.randomUUID(),
                    remotePort: 0,
                    remoteBindAddress: '127.0.0.1',
                    targetHost: '127.0.0.1',
                    targetPort: 0
                  }
                ])
              }
            >
              <Plus size={13} /> Add remote forward
            </Button>
          }
        />
        {remoteForwards.length === 0 && (
          <div className="border-border-subtle text-text-muted rounded-md border border-dashed p-4 text-center text-xs">
            No remote forwards. Add one to expose a local service on the remote host, like ssh -R.
          </div>
        )}
        {remoteForwards.map(rf => (
          <div
            key={rf.id}
            className="border-border-subtle flex flex-col gap-2 rounded-md border p-2.5"
          >
            <div className="flex items-center gap-2">
              <div className="w-48 shrink-0">
                <Select
                  size="sm"
                  aria-label="Bind address"
                  value={rf.remoteBindAddress ?? '127.0.0.1'}
                  onChange={e => updateRemote(rf.id, { remoteBindAddress: e.target.value })}
                  options={[
                    { value: '127.0.0.1', label: '127.0.0.1 (loopback)' },
                    { value: '0.0.0.0', label: '0.0.0.0 (all interfaces)' }
                  ]}
                />
              </div>
              <span className="text-text-muted text-xs">:</span>
              <div className="w-24 shrink-0">
                <Input
                  size="sm"
                  type="number"
                  aria-label="Remote port"
                  placeholder="8080"
                  value={Number.isFinite(rf.remotePort) ? rf.remotePort : ''}
                  onChange={e => updateRemote(rf.id, { remotePort: portOrNaN(e.target.value) })}
                />
              </div>
              <span className="text-text-muted text-xs">→</span>
              <div className="min-w-0 flex-1">
                <Input
                  size="sm"
                  aria-label="Target host"
                  placeholder="127.0.0.1"
                  value={rf.targetHost ?? ''}
                  onChange={e => {
                    // The confirmation names one target: a different host needs its own.
                    updateRemote(rf.id, {
                      targetHost: e.target.value,
                      allowNonLoopbackTarget: undefined
                    });
                  }}
                />
              </div>
              <span className="text-text-muted text-xs">:</span>
              <div className="w-24 shrink-0">
                <Input
                  size="sm"
                  type="number"
                  aria-label="Target port"
                  placeholder="3000"
                  value={rf.targetPort || ''}
                  onChange={e => updateRemote(rf.id, { targetPort: port(e.target.value) })}
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                title="Remove this remote forward"
                aria-label="Remove this remote forward"
                onClick={() => setRemote(remoteForwards.filter(x => x.id !== rf.id))}
              >
                <X size={14} />
              </Button>
            </div>

            {rf.remotePort === 0 && (
              <span className="text-text-muted text-xs">Port 0: server picks a free port.</span>
            )}

            {rf.remoteBindAddress === '0.0.0.0' && (
              <Note tone="warning">
                Exposure on 0.0.0.0 also depends on the server's GatewayPorts setting in
                sshd_config. By default, OpenSSH keeps forwards on loopback.
              </Note>
            )}

            {(rf.targetHost ?? '').trim() !== '' && !isLoopbackHost(rf.targetHost) && (
              <div className="flex flex-col gap-2">
                <Note tone="warning">
                  Warning: Exposing target {rf.targetHost}:{rf.targetPort || 'port'} allows any user
                  or process on the remote SSH server (and anyone with network access to its
                  forwarded port) to reach that LAN address through your computer.
                </Note>
                <Checkbox
                  label="I understand that any user on the remote server can reach this address through my computer"
                  checked={!!rf.allowNonLoopbackTarget}
                  onChange={e => updateRemote(rf.id, { allowNonLoopbackTarget: e.target.checked })}
                />
              </div>
            )}
          </div>
        ))}
      </div>

      {/* ── SOCKS5 proxy (-D) ── */}
      <div className="flex flex-col gap-3">
        <SectionHeading
          title="SOCKS5 proxy (-D)"
          actions={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() =>
                setDynamic([...dynamicForwards, { id: crypto.randomUUID(), localPort: 0 }])
              }
            >
              <Plus size={13} /> Add SOCKS5 proxy
            </Button>
          }
        />
        {dynamicForwards.length === 0 && (
          <div className="border-border-subtle text-text-muted rounded-md border border-dashed p-4 text-center text-xs">
            No SOCKS5 proxies. Add one to route local application traffic through this host, like
            ssh -D.
          </div>
        )}
        {dynamicForwards.map(df => (
          <div key={df.id} className="flex items-center gap-2">
            <span className="text-text-muted text-xs">127.0.0.1:</span>
            <div className="w-24">
              <Input
                size="sm"
                type="number"
                aria-label="Local port"
                placeholder="1080"
                value={df.localPort || ''}
                onChange={e => updateDynamic(df.id, { localPort: port(e.target.value) })}
              />
            </div>
            <span className="text-text-muted text-xs">SOCKS5 proxy</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              title="Remove this SOCKS5 proxy"
              aria-label="Remove this SOCKS5 proxy"
              onClick={() => setDynamic(dynamicForwards.filter(x => x.id !== df.id))}
            >
              <X size={14} />
            </Button>
          </div>
        ))}
        <span className="field__hint">
          Any program on this computer can use it while connected.
        </span>
      </div>

      {/* ── Validation errors ── */}
      {Object.values(errors).length > 0 && (
        <div className="flex flex-col gap-1">
          {Array.from(new Set(Object.values(errors))).map((err, i) => (
            <span key={i} className="field__error">
              {err}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export const forwardsSummary = (draft: SshDraft) => {
  const total =
    (draft.forwards?.length ?? 0) +
    (draft.remoteForwards?.length ?? 0) +
    (draft.dynamicForwards?.length ?? 0);
  return total > 0 ? String(total) : undefined;
};

// ── Terminal ────────────────────────────────────

export function SshTerminalSection({ draft, patch }: Props) {
  const terminal = draft.terminal ?? {};
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Terminal" />
      <Input
        label="Run after login"
        value={draft.startupCommand ?? ''}
        onChange={e => patch({ startupCommand: e.target.value || undefined })}
        placeholder="cd /srv/app && tmux attach"
        className="font-mono text-xs"
        spellCheck={false}
      />
      <Row>
        <div className="flex-1">
          <Input
            label="TERM"
            value={terminal.term ?? ''}
            onChange={e => patch({ terminal: { ...terminal, term: e.target.value || undefined } })}
            placeholder={`${SSH_HOST_DEFAULTS.term} (default)`}
          />
        </div>
        <div className="flex-1">
          <OptionalNumberInput
            label="Scrollback lines"
            value={terminal.scrollback}
            onChange={scrollback => patch({ terminal: { ...terminal, scrollback } })}
            placeholder={`${SSH_HOST_DEFAULTS.scrollback} (default)`}
          />
        </div>
      </Row>
    </div>
  );
}

// ── Used by ─────────────────────────────────────

/** The connections whose tunnel goes through `hostId`. */
const throughHost =
  (hostId: string): TunnelMatch =>
  config =>
    config.sshTunnel?.hostId === hostId ? {} : undefined;

export function SshUsedBySection({ ctx }: Props) {
  const hosts = useSshStore(s => s.hosts);
  const configId = ctx.configId;
  const match = useMemo(() => (configId ? throughHost(configId) : undefined), [configId]);
  const tunnels = useConnectionsTunnelledThrough(match);
  const jumps = ctx.configId ? hosts.filter(h => h.jumpHostId === ctx.configId) : [];

  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Used by" />
      <span className="field__hint -mt-2">
        Connections that go through this host. Changing its login changes theirs.
      </span>
      {tunnels.length + jumps.length === 0 ? (
        <div className="border-border-subtle text-text-muted rounded-md border border-dashed p-4 text-center text-xs">
          {ctx.isNew ? 'A new host isn’t used by anything yet.' : 'Nothing goes through this host.'}
        </div>
      ) : (
        <div className="border-border-subtle overflow-hidden rounded-md border">
          {tunnels.map(c => (
            <div
              key={c.id}
              className="border-border-subtle flex items-center gap-2 border-b px-2.5 py-1.5 text-sm last:border-b-0"
            >
              <Database size={13} className="text-text-muted" /> {c.name}
              <span className="text-text-muted ml-auto text-xs">tunnel</span>
            </div>
          ))}
          {jumps.map(h => (
            <div
              key={h.id}
              className="border-border-subtle flex items-center gap-2 border-b px-2.5 py-1.5 text-sm last:border-b-0"
            >
              <span className="text-text-muted text-xs">SSH</span> {h.name}
              <span className="text-text-muted ml-auto text-xs">jump host</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export const usedBySummary = (_draft: SshDraft, ctx: DialogContext) => {
  const hostId = ctx.configId;
  if (!hostId) return undefined;
  const n =
    connectionsTunnelledThrough(throughHost(hostId)).length +
    useSshStore.getState().hosts.filter(h => h.jumpHostId === hostId).length;
  return n ? String(n) : undefined;
};
