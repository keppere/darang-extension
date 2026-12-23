import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SshKnownHost } from '@ext/ssh/shared/types';
import { sshApi } from '../ssh.api';
import { Button, Dialog, Input } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';

const where = (k: Pick<SshKnownHost, 'host' | 'port'>) =>
  k.port === 22 ? k.host : `${k.host}:${k.port}`;

/**
 * The host keys this device trusts (Settings → SSH hosts → Known hosts).
 *
 * Removing one is how a legitimately changed server key gets accepted: the
 * connection refuses a changed key outright, and after removal the next
 * connection asks about it as a new host.
 */
export function KnownHostsDialog({ onClose }: { onClose: () => void }) {
  const [entries, setEntries] = useState<SshKnownHost[] | null>(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** Summary of the last import, shown in the dialog. */
  const [notice, setNotice] = useState('');
  /** The row asking "remove?" — confirmed inline: app-level confirm dialogs
      render beneath this modal and could not be clicked. */
  const [confirming, setConfirming] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setEntries(await sshApi.listKnownHosts());
    } catch (err) {
      setError(errorMessage(err));
      setEntries([]);
    }
  }, []);

  useEffect(() => {
    async function refresh() {
      await load();
    }
    void refresh();
  }, [load]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!entries) return [];
    return q
      ? entries.filter(e => `${where(e)} ${e.keyType} ${e.fingerprint}`.toLowerCase().includes(q))
      : entries;
  }, [entries, filter]);

  const keyOf = (e: SshKnownHost) =>
    e.revoked ? `revoked:${e.keyBase64}` : `${e.host}:${e.port}:${e.keyType}`;

  const remove = async (entry: SshKnownHost) => {
    setConfirming(null);
    try {
      await sshApi.removeKnownHost(entry.host, entry.port, entry.keyType);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const importFromOpenSsh = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await sshApi.importKnownHosts();
      await load();
      if (!r.found) {
        setNotice('There is no ~/.ssh/known_hosts file on this device.');
        return;
      }
      const parts = [`${r.imported} key${r.imported === 1 ? '' : 's'} imported.`];
      if (r.alreadyTrusted) parts.push(`${r.alreadyTrusted} already trusted.`);
      if (r.conflicts) {
        parts.push(
          `${r.conflicts} differ from the key trusted here and were left alone — check them before replacing.`
        );
      }
      if (r.hashedUnmatched) {
        parts.push(
          `${r.hashedUnmatched} hashed entr${r.hashedUnmatched === 1 ? 'y' : 'ies'} matched no saved SSH host (hashed names can only be matched, not read).`
        );
      }
      if (r.revoked) {
        parts.push(
          `${r.revoked} revoked key${r.revoked === 1 ? '' : 's'} will be refused for every host.`
        );
      }
      if (r.skipped) parts.push(`${r.skipped} skipped (certificate authorities, wildcards).`);
      setNotice(parts.join(' '));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog isOpen onClose={onClose} title="Known hosts" size="lg">
      <Dialog.Body>
        <p className="text-text-secondary m-0 text-sm">
          SSH host keys this device trusts. They stay on this device and are never synced.
        </p>
        <Input
          size="sm"
          placeholder="Filter by host, key type or fingerprint"
          aria-label="Filter known hosts"
          value={filter}
          onChange={e => setFilter(e.target.value)}
        />
        {error && <div className="text-error bg-error-muted rounded-md p-2 text-sm">{error}</div>}
        {notice && (
          <div
            role="status"
            className="bg-bg-surface-high text-text-secondary rounded-md p-2 text-sm"
          >
            {notice}
          </div>
        )}
        <div className="border-border-subtle max-h-80 overflow-y-auto rounded-md border">
          {entries === null ? (
            <div className="text-text-muted p-3 text-sm">Loading…</div>
          ) : shown.length === 0 ? (
            <div className="text-text-muted p-3 text-sm">
              {entries.length === 0 ? 'No trusted host keys yet.' : 'Nothing matches.'}
            </div>
          ) : (
            shown.map(entry => (
              <div
                key={keyOf(entry)}
                className="border-border-subtle flex items-center gap-3 border-b px-3 py-2 last:border-b-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-text-primary truncate text-sm">
                    {entry.revoked ? (
                      <span className="text-error font-medium">Revoked for every host</span>
                    ) : (
                      where(entry)
                    )}
                  </div>
                  <div
                    className="text-text-muted truncate font-mono text-xs"
                    title={entry.fingerprint}
                  >
                    {entry.keyType} · {entry.fingerprint}
                  </div>
                </div>
                <span className="text-text-muted shrink-0 text-xs">
                  {new Date(entry.addedAt).toLocaleDateString()}
                </span>
                {entry.revoked ? (
                  <span
                    className="text-text-muted shrink-0 text-xs"
                    title="From an @revoked line in ~/.ssh/known_hosts. Remove the line and import again to lift it."
                  >
                    from known_hosts
                  </span>
                ) : confirming === keyOf(entry) ? (
                  <>
                    <span className="text-text-secondary shrink-0 text-xs">Stop trusting it?</span>
                    <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                      Keep
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => void remove(entry)}>
                      Remove
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => setConfirming(keyOf(entry))}>
                    Remove
                  </Button>
                )}
              </div>
            ))
          )}
        </div>
      </Dialog.Body>
      <Dialog.Footer>
        <Button onClick={() => void importFromOpenSsh()} loading={busy} disabled={busy}>
          Import from ~/.ssh/known_hosts
        </Button>
        <span className="flex-1" />
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}
