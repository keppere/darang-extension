import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import type { SshConfigCandidate, SshHostConfig } from '@ext/ssh/shared/types';
import { sshApi } from '../ssh.api';
import { useSshStore } from '../ssh.store';
import { activeWorkspaceProjects } from '@host/renderer/workspaceScope';
import { Button, Checkbox, Dialog } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';

const address = (c: Pick<SshConfigCandidate, 'user' | 'host' | 'port'>) =>
  `${c.user ? `${c.user}@` : ''}${c.host}${c.port !== 22 ? `:${c.port}` : ''}`;

/** A config host as a Darang host: its key file if it has one, otherwise ask for a password. */
export function hostFromConfig(c: SshConfigCandidate): SshHostConfig {
  return {
    id: crypto.randomUUID(),
    name: c.alias,
    kind: 'ssh',
    host: c.host,
    port: c.port,
    user: c.user ?? '',
    auth: c.identityFile
      ? { method: 'privateKey', privateKeyPath: c.identityFile }
      : { method: 'password', savePassword: false },
    environment: 'development',
    // Imported into the workspace on screen, as a host saved from the dialog is.
    projects: activeWorkspaceProjects()
  };
}

/**
 * Import hosts from ~/.ssh/config (Settings → Terminal). Main parses the file
 * — never running anything in it — and this lists the concrete hosts, with
 * the ones already saved in Darang unticked.
 */
export function ImportSshConfigDialog({ onClose }: { onClose: () => void }) {
  const saved = useSshStore(s => s.hosts);
  const addHost = useSshStore(s => s.add);
  const updateHost = useSshStore(s => s.update);
  const [scan, setScan] = useState<{ found: boolean; hosts: SshConfigCandidate[] } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const isSaved = useMemo(() => {
    const keys = new Set(saved.map(h => `${h.user}@${h.host}:${h.port}`.toLowerCase()));
    const names = new Set(saved.map(h => h.name.toLowerCase()));
    return (c: SshConfigCandidate) =>
      names.has(c.alias.toLowerCase()) ||
      keys.has(`${c.user ?? ''}@${c.host}:${c.port}`.toLowerCase());
  }, [saved]);

  const onScanned = useEffectEvent((result: { found: boolean; hosts: SshConfigCandidate[] }) => {
    setScan(result);
    setSelected(new Set(result.hosts.filter(h => !isSaved(h)).map(h => h.alias)));
  });

  // Scanned once when the dialog opens.
  useEffect(() => {
    sshApi
      .scanSshConfig()
      .then(result => onScanned(result))
      .catch(err => setError(errorMessage(err)));
  }, []);

  const toggle = (alias: string, on: boolean) =>
    setSelected(s => {
      const next = new Set(s);
      if (on) next.add(alias);
      else next.delete(alias);
      return next;
    });

  const importSelected = async () => {
    if (!scan) return;
    setBusy(true);
    setError('');
    try {
      const imported = new Map<string, SshHostConfig>();
      for (const candidate of scan.hosts.filter(h => selected.has(h.alias))) {
        // OpenSSH aliases match case-insensitively.
        imported.set(candidate.alias.toLowerCase(), await addHost(hostFromConfig(candidate)));
        // Untick as each lands, so a retry after a failure doesn't add it twice.
        setSelected(prev => {
          const next = new Set(prev);
          next.delete(candidate.alias);
          return next;
        });
      }
      // ProxyJump through a single alias becomes "Connect through" when that
      // host is saved (now or before). Chains and user@host forms are left out.
      for (const [alias, host] of imported) {
        const jumpAlias = scan.hosts.find(h => h.alias.toLowerCase() === alias)?.proxyJump;
        if (!jumpAlias || /[,@:]/.test(jumpAlias)) continue;
        const jump =
          imported.get(jumpAlias.toLowerCase()) ??
          useSshStore.getState().hosts.find(h => h.name.toLowerCase() === jumpAlias.toLowerCase());
        if (jump && jump.id !== host.id) await updateHost({ ...host, jumpHostId: jump.id });
      }
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog isOpen onClose={onClose} title="Import hosts from ~/.ssh/config" size="lg">
      <Dialog.Body>
        {error && <div className="text-error bg-error-muted rounded-md p-2 text-sm">{error}</div>}
        {!scan ? (
          !error && <div className="text-text-muted text-sm">Reading ~/.ssh/config…</div>
        ) : !scan.found ? (
          <div className="text-text-muted text-sm">
            There is no ~/.ssh/config file on this device.
          </div>
        ) : scan.hosts.length === 0 ? (
          <div className="text-text-muted text-sm">
            ~/.ssh/config names no concrete hosts (only patterns such as <code>Host *</code>).
          </div>
        ) : (
          <>
            <p className="text-text-secondary m-0 text-sm">
              Hosts with a key file use it; the others ask for a password when you connect.
              {scan.hosts.some(h => h.proxyJump) &&
                ' A ProxyJump through one saved or imported host becomes its jump host.'}
            </p>
            <div className="border-border-subtle max-h-80 overflow-y-auto rounded-md border">
              {scan.hosts.map(c => (
                <div
                  key={c.alias}
                  className="border-border-subtle flex items-center gap-3 border-b px-3 py-2 last:border-b-0"
                >
                  <Checkbox
                    aria-label={`Import ${c.alias}`}
                    checked={selected.has(c.alias)}
                    onChange={e => toggle(c.alias, e.target.checked)}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-text-primary truncate text-sm">
                      {c.alias}
                      {isSaved(c) && (
                        <span className="text-text-muted ml-2 text-xs">already saved</span>
                      )}
                    </div>
                    <div className="text-text-muted truncate text-xs">
                      {address(c)}
                      {c.identityFile ? ` · key ${c.identityFile}` : ' · password'}
                      {c.proxyJump ? ` · via ${c.proxyJump}` : ''}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </Dialog.Body>
      <Dialog.Footer>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="primary"
          onClick={() => void importSelected()}
          loading={busy}
          disabled={busy || selected.size === 0}
        >
          Import {selected.size || ''} host{selected.size === 1 ? '' : 's'}
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}
