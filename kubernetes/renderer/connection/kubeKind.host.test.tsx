// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeClusterConfig } from '@ext/kubernetes/shared/types';

const kubeApi = vi.hoisted(() => ({ test: vi.fn(), add: vi.fn(), update: vi.fn() }));
vi.mock('../kube.api', () => ({ kubeApi }));
vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
vi.mock('../openKubeCluster', () => ({ openKubeCluster: vi.fn() }));

import { useKubeStore } from '../kube.store';
import { effectiveReadOnly, emptyKubeDraft, kubeFromCluster, KUBE_KIND } from './kubeKind';
import type { DialogContext } from '@host/renderer/connectionDialog';
import type { KubeDraft } from './kubeDraft';

const identity = { name: 'prod-eks', environment: 'development' as const, color: '' };

const cluster: KubeClusterConfig = {
  id: 'k1',
  name: 'prod-eks',
  kind: 'kubernetes',
  contextName: 'prod',
  serverUrl: 'https://api.example.com',
  authKind: 'exec',
  insecureSkipTlsVerify: false,
  credentialSource: 'sealed',
  defaultNamespace: 'payments',
  readOnly: true,
  environment: 'production',
  color: 'red'
};

const read = (extra: Partial<KubeDraft> = {}): KubeDraft => ({
  ...emptyKubeDraft(),
  id: 'dialog-id',
  handle: 'h1',
  contexts: [],
  contextName: 'prod',
  ...extra
});

const ctx = (extra: Partial<DialogContext> = {}): DialogContext =>
  ({
    isNew: true,
    cache: { get: () => undefined, set: vi.fn() },
    ...extra
  }) as unknown as DialogContext;

beforeEach(() => {
  vi.clearAllMocks();
  useKubeStore.setState({ clusters: [] });
});

describe('the Kubernetes connection kind', () => {
  it('is a Remote access kind with its own sections, and a name drawn from the context', () => {
    expect(KUBE_KIND).toMatchObject({ id: 'kubernetes', family: 'remote' });
    expect(KUBE_KIND.sections.map(s => s.id)).toEqual([
      'cluster',
      'credentials',
      'scope',
      'safety',
      'usedby'
    ]);
    expect(KUBE_KIND.suggestName?.(read())).toBe('prod');
    expect(KUBE_KIND.suggestName?.(emptyKubeDraft())).toBeUndefined();
  });

  it('counts the database connections that go through the cluster', async () => {
    const { useConnectionsStore } = await import('@renderer/store/connections.store');
    useConnectionsStore.setState({
      configs: [
        { id: 'a', name: 'pg', kubeTunnel: { clusterId: 'k1' } },
        { id: 'b', name: 'other', kubeTunnel: { clusterId: 'k2' } },
        { id: 'c', name: 'direct' }
      ] as never
    });
    const usedBy = KUBE_KIND.sections.find(s => s.id === 'usedby')!;
    const ctx = (configId?: string) => ({ configId }) as never;
    expect(usedBy.summary?.(emptyKubeDraft(), ctx('k1'), identity)).toBe('1');
    expect(usedBy.summary?.(emptyKubeDraft(), ctx('k3'), identity)).toBeUndefined();
    expect(usedBy.summary?.(emptyKubeDraft(), ctx(), identity)).toBeUndefined();
  });

  it('asks for a kubeconfig, then a context, then a sane namespace', () => {
    expect(KUBE_KIND.validate(emptyKubeDraft(), identity).cluster?.kubeconfig).toMatch(
      /Paste a kubeconfig/
    );
    expect(
      KUBE_KIND.validate({ ...emptyKubeDraft(), pasted: 'kind: Config' }, identity).cluster
        ?.kubeconfig
    ).toMatch(/Read the kubeconfig/);
    expect(KUBE_KIND.validate(read({ contextName: '' }), identity).cluster?.context).toBeDefined();
    expect(
      KUBE_KIND.validate(read({ defaultNamespace: 'Not_Valid' }), identity).scope
    ).toBeDefined();
    expect(KUBE_KIND.validate(read({ defaultNamespace: 'payments' }), identity)).toEqual({});
  });

  it('ignores text left in the paste box once the person chose a file', () => {
    const draft = {
      ...emptyKubeDraft(),
      source: 'file' as const,
      filePath: '/home/me/.kube/config',
      pasted: 'postgres://app@db.internal:5432/shop'
    };
    expect(KUBE_KIND.validate(draft, identity).cluster?.kubeconfig).toBe(
      'Read the kubeconfig first.'
    );
  });

  it('accepts a kubeconfig whose keys are quoted', () => {
    const draft = { ...emptyKubeDraft(), pasted: "'clusters':\n  - name: c1\n" };
    expect(KUBE_KIND.validate(draft, identity).cluster?.kubeconfig).toBe(
      'Read the kubeconfig first.'
    );
  });

  it('distinguishes an empty paste from a non-kubeconfig paste', () => {
    // Empty and whitespace pastes show the normal placeholder prompt
    expect(KUBE_KIND.validate(emptyKubeDraft(), identity).cluster?.kubeconfig).toBe(
      'Paste a kubeconfig or choose a file.'
    );
    expect(
      KUBE_KIND.validate({ ...emptyKubeDraft(), pasted: '   \n\t  ' }, identity).cluster?.kubeconfig
    ).toBe('Paste a kubeconfig or choose a file.');

    // Non-empty text that is not a kubeconfig shape
    expect(
      KUBE_KIND.validate(
        { ...emptyKubeDraft(), pasted: 'postgres://app@db.internal:5432/shop' },
        identity
      ).cluster?.kubeconfig
    ).toBe(
      'That is not a kubeconfig. Paste the contents of a kubeconfig file, or choose the file.'
    );
    expect(
      KUBE_KIND.validate({ ...emptyKubeDraft(), pasted: 'just some random text' }, identity).cluster
        ?.kubeconfig
    ).toBe(
      'That is not a kubeconfig. Paste the contents of a kubeconfig file, or choose the file.'
    );

    // Kubeconfig shapes still prompt to read
    expect(
      KUBE_KIND.validate({ ...emptyKubeDraft(), pasted: 'apiVersion: v1\nkind: Config' }, identity)
        .cluster?.kubeconfig
    ).toBe('Read the kubeconfig first.');
    expect(
      KUBE_KIND.validate({ ...emptyKubeDraft(), pasted: 'clusters:\n- name: c1' }, identity).cluster
        ?.kubeconfig
    ).toBe('Read the kubeconfig first.');
  });

  it('lets a saved cluster be edited without reading a kubeconfig again', () => {
    const { draft } = kubeFromCluster(cluster);
    expect(KUBE_KIND.validate(draft, identity)).toEqual({});
    expect(draft).toMatchObject({
      id: 'k1',
      contextName: 'prod',
      defaultNamespace: 'payments',
      readOnly: true
    });
  });

  it('keeps where a saved cluster takes its credentials from', () => {
    const { draft } = kubeFromCluster({
      ...cluster,
      credentialSource: 'linked',
      linkedFile: '~/.kube/config'
    });
    expect(draft.credentialSource).toBe('linked');
  });

  it('asks for a kubeconfig that was given but not read, even when editing a saved cluster', () => {
    const { draft } = kubeFromCluster(cluster);
    expect(
      KUBE_KIND.validate({ ...draft, pasted: 'kind: Config' }, identity).cluster?.kubeconfig
    ).toMatch(/Read the kubeconfig/);
  });

  it('starts a production cluster read-only unless the user chose otherwise', () => {
    expect(effectiveReadOnly(emptyKubeDraft(), { ...identity, environment: 'production' })).toBe(
      true
    );
    expect(effectiveReadOnly(emptyKubeDraft(), identity)).toBe(false);
    expect(
      effectiveReadOnly(
        { ...emptyKubeDraft(), readOnly: false },
        { ...identity, environment: 'production' }
      )
    ).toBe(false);
  });

  it('shows on the Safety rail what saving would do: writable on DEV, read-only on production', () => {
    const safety = KUBE_KIND.sections.find(section => section.id === 'safety');
    const summary = (readOnly: boolean | null, environment: 'development' | 'production') =>
      safety?.summary?.({ ...emptyKubeDraft(), readOnly }, ctx(), { ...identity, environment });
    expect(summary(null, 'development')).toBe('writes on');
    expect(summary(null, 'production')).toBe('read-only');
    expect(summary(true, 'development')).toBe('read-only');
    expect(summary(false, 'production')).toBe('writes on');
  });

  describe('testing', () => {
    it('sends the id the dialog allocated and the import, and maps the steps', async () => {
      kubeApi.test.mockResolvedValue({
        ok: true,
        serverVersion: 'v1.30',
        steps: [
          { id: 'config', label: 'Kubeconfig read', state: 'ok' },
          { id: 'identity', label: 'Signed in', state: 'warn', detail: 'Cannot tell who you are.' }
        ]
      });
      const result = await KUBE_KIND.test(read(), identity, ctx());
      expect(kubeApi.test).toHaveBeenCalledWith({
        id: 'dialog-id',
        import: { handle: 'h1', contextName: 'prod' }
      });
      expect(result).toMatchObject({
        success: true,
        serverVersion: 'v1.30',
        note: 'Cannot tell who you are.'
      });
      expect(result.steps!.map(s => [s.id, s.state])).toEqual([
        ['kubeconfig', 'ok'],
        ['identity', 'ok']
      ]);
    });

    it('says why a kubeconfig could not be read, instead of "still being read"', async () => {
      const unread = { ...emptyKubeDraft(), pasted: 'kind: Config\nclusters: [' };
      await expect(KUBE_KIND.test(unread, identity, ctx())).rejects.toThrow(/still being read/);
      const cache = {
        get: <T,>() => 'This is not valid YAML: unexpected end' as T,
        set: vi.fn()
      };
      await expect(KUBE_KIND.test(unread, identity, ctx({ cache }))).rejects.toThrow(
        /not valid YAML/
      );
    });

    it('says a kubeconfig without contexts has nothing to connect to', async () => {
      const noContext = { ...read(), contextName: '', contexts: [] };
      await expect(KUBE_KIND.test(noContext, identity, ctx())).rejects.toThrow(/no context/);
      expect(kubeApi.test).not.toHaveBeenCalled();
    });

    it('says a credential plugin needs approving, and hands the dialog what to show', async () => {
      const set = vi.fn();
      const pendingExec = { command: 'aws', args: ['eks', 'get-token'], env: [], hash: 'h' };
      kubeApi.test.mockResolvedValue({
        ok: false,
        pendingExec,
        steps: [
          { id: 'config', label: 'Kubeconfig read', state: 'ok' },
          { id: 'plugin', label: 'Credential plugin needs your approval', state: 'needs-approval' }
        ]
      });
      const result = await KUBE_KIND.test(
        read(),
        identity,
        ctx({ cache: { get: () => undefined, set } })
      );
      expect(result.success).toBe(false);
      expect(result.error).toContain('aws eks get-token');
      expect(result.steps![1]).toMatchObject({ id: 'plugin', state: 'failed' });
      expect(set).toHaveBeenCalledWith('kube:pendingExec', pendingExec);
      expect(KUBE_KIND.sectionForStep('plugin')).toBe('credentials');
    });

    it('does not call the cluster while the kubeconfig is still being read', async () => {
      await expect(
        KUBE_KIND.test({ ...emptyKubeDraft(), pasted: 'kind: Config' }, identity, ctx())
      ).rejects.toThrow(/still being read/);
      await expect(KUBE_KIND.test(emptyKubeDraft(), identity, ctx())).rejects.toThrow(
        /Read a kubeconfig first/
      );
      expect(kubeApi.test).not.toHaveBeenCalled();
    });

    it('rejects test when pasted text is not a kubeconfig', async () => {
      await expect(
        KUBE_KIND.test({ ...emptyKubeDraft(), pasted: 'not-a-kubeconfig' }, identity, ctx())
      ).rejects.toThrow(
        'That is not a kubeconfig. Paste the contents of a kubeconfig file, or choose the file.'
      );
      expect(kubeApi.test).not.toHaveBeenCalled();
    });

    it('treats an empty configId as no configId, as the dialog passes it for a new connection', async () => {
      kubeApi.test.mockResolvedValue({ ok: true, steps: [] });
      await KUBE_KIND.test(read(), identity, ctx({ configId: '' }));
      expect(kubeApi.test).toHaveBeenCalledWith(expect.objectContaining({ id: 'dialog-id' }));
    });
  });

  describe('saving', () => {
    it('adds a cluster under the id it was tested with, with its choices', async () => {
      kubeApi.add.mockResolvedValue({ id: 'dialog-id' });
      const id = await KUBE_KIND.save(
        read({ defaultNamespace: ' payments ', credentialSource: 'sealed' }),
        { name: 'prod-eks', environment: 'production', color: 'red' },
        ctx({ configId: '' })
      );
      expect(id).toBe('dialog-id');
      expect(kubeApi.add).toHaveBeenCalledWith({
        id: 'dialog-id',
        name: 'prod-eks',
        environment: 'production',
        color: 'red',
        defaultNamespace: 'payments',
        readOnly: true,
        credentialSource: 'sealed',
        import: { handle: 'h1', contextName: 'prod' }
      });
    });

    it('updates a saved cluster, keeping its credentials unless a kubeconfig was read again', async () => {
      kubeApi.update.mockResolvedValue(cluster);
      const { draft, identity: saved } = kubeFromCluster(cluster);
      await KUBE_KIND.save(draft, saved, ctx({ configId: 'k1', isNew: false }));
      expect(kubeApi.update).toHaveBeenCalledTimes(1);
      const sent = kubeApi.update.mock.calls[0][0];
      expect(sent).toMatchObject({ id: 'k1', defaultNamespace: 'payments', readOnly: true });
      expect(sent).not.toHaveProperty('import');
    });
  });
});
