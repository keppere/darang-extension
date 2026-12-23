// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeClusterConfig, KubeObjectRef } from '@ext/kubernetes/shared/types';

const bridge = vi.hoisted(() => ({
  write: vi.fn(),
  onStreamEvent: vi.fn(),
  streamStop: vi.fn(() => Promise.resolve())
}));
vi.mock('./kube.api', () => ({ kubeApi: bridge }));
const dialogs = vi.hoisted(() => ({
  confirm: vi.fn(),
  prompt: vi.fn(),
  alert: vi.fn((_options: { title?: string; message: string }) => Promise.resolve())
}));
vi.mock('@renderer/store/dialog.store', () => ({ useDialogStore: { getState: () => dialogs } }));
vi.mock('@renderer/bridge/raw', () => ({ rawApi: {}, invoke: vi.fn() }));
vi.mock('@renderer/utils/recentConnections', () => ({ forgetConnection: vi.fn() }));

import { useKubeStore } from './kube.store';
import {
  confirmChange,
  deleteObject,
  deleteSecretKey,
  drainNode,
  rollbackRelease,
  scaleObject,
  sendChange,
  setSecretKey
} from './changeObject';
import { kubeObjectMenu } from './objectMenu';
import { useKubeTreeStore } from './kubeTree.store';

const cluster = (extra: Partial<KubeClusterConfig> = {}): KubeClusterConfig => ({
  id: 'k1',
  name: 'prod-eu',
  kind: 'kubernetes',
  contextName: 'c',
  serverUrl: 'https://x',
  authKind: 'token',
  insecureSkipTlsVerify: false,
  credentialSource: 'sealed',
  readOnly: false,
  ...extra
});
const pod: KubeObjectRef = {
  group: '',
  version: 'v1',
  resource: 'pods',
  kind: 'Pod',
  name: 'p',
  namespace: 'a'
};
const deployment: KubeObjectRef = {
  group: 'apps',
  version: 'v1',
  resource: 'deployments',
  kind: 'Deployment',
  name: 'd',
  namespace: 'a'
};
const node: KubeObjectRef = {
  group: '',
  version: 'v1',
  resource: 'nodes',
  kind: 'Node',
  name: 'n1'
};

beforeEach(() => {
  vi.clearAllMocks();
  useKubeStore.setState({ clusters: [cluster()] });
  bridge.write.mockResolvedValue({ summary: 'ok' });
});

describe('confirmChange', () => {
  it('asks once on an ordinary cluster, and says no when the user does', async () => {
    dialogs.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const options = { title: 't', message: 'm', confirmText: 'Go' };
    expect(await confirmChange('k1', options)).toEqual({});
    expect(await confirmChange('k1', options)).toBeNull();
    expect(dialogs.prompt).not.toHaveBeenCalled();
  });

  it("makes a production cluster's name be typed, and sends what was typed", async () => {
    useKubeStore.setState({ clusters: [cluster({ environment: 'production' })] });
    dialogs.prompt.mockResolvedValueOnce('prod-eu').mockResolvedValueOnce(null);
    const asked = await confirmChange('k1', {
      title: 't',
      message: 'm',
      confirmText: 'Go',
      danger: true
    });
    expect(asked).toEqual({ confirm: 'prod-eu' });
    const options = dialogs.prompt.mock.calls[0][0];
    expect(options.isDangerous).toBe(true);
    expect(options.validator('prod-eu').isValid).toBe(true);
    expect(options.validator('prod').isValid).toBe(false);
    expect(options.promptDefaultValue).toBeUndefined();
    expect(await confirmChange('k1', { title: 't', message: 'm', confirmText: 'Go' })).toBeNull();
    expect(dialogs.confirm).not.toHaveBeenCalled();
  });
});

describe('changes', () => {
  it('sends a delete only after the user agrees, with the typed name for production', async () => {
    dialogs.confirm.mockResolvedValueOnce(false);
    expect(await deleteObject('k1', pod)).toBe(false);
    expect(bridge.write).not.toHaveBeenCalled();

    useKubeStore.setState({ clusters: [cluster({ environment: 'production' })] });
    dialogs.prompt.mockResolvedValueOnce('prod-eu');
    expect(await deleteObject('k1', pod)).toBe(true);
    expect(bridge.write).toHaveBeenCalledWith({
      id: 'k1',
      action: { type: 'delete', ref: pod },
      confirm: 'prod-eu'
    });
  });

  it('asks how many replicas, rejecting what is not a count, then confirms', async () => {
    dialogs.prompt.mockResolvedValueOnce('4');
    dialogs.confirm.mockResolvedValueOnce(true);
    expect(await scaleObject('k1', deployment, 2)).toBe(true);
    const prompt = dialogs.prompt.mock.calls[0][0];
    expect(prompt.promptDefaultValue).toBe('2');
    for (const bad of ['', '-1', '1.5', 'x', '10001'])
      expect(prompt.validator(bad).isValid).toBe(false);
    expect(prompt.validator('0').isValid).toBe(true);
    expect(bridge.write).toHaveBeenCalledWith({
      id: 'k1',
      action: { type: 'scale', ref: deployment, replicas: 4 }
    });

    dialogs.prompt.mockResolvedValueOnce(null);
    expect(await scaleObject('k1', deployment)).toBe(false);
  });

  it('does not ask for a confirmation of a change a read-only cluster will refuse', async () => {
    useKubeStore.setState({ clusters: [cluster({ readOnly: true })] });
    expect(await confirmChange('k1', { title: 't', message: 'm', confirmText: 'Go' })).toBeNull();
    expect(dialogs.alert).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'This cluster is read-only' })
    );
    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(dialogs.prompt).not.toHaveBeenCalled();
    expect(await deleteObject('k1', pod)).toBe(false);
    expect(bridge.write).not.toHaveBeenCalled();
  });

  it('shows a refusal instead of failing silently', async () => {
    bridge.write.mockRejectedValueOnce(new Error('This cluster is read-only'));
    expect(await sendChange('k1', { type: 'delete', ref: pod })).toBeNull();
    expect(dialogs.alert).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'This cluster is read-only' })
    );
  });

  it('has the tree list its kinds again after a change, but not after a dry run', async () => {
    const reloadLoaded = vi.fn();
    const original = useKubeTreeStore.getState().reloadLoaded;
    useKubeTreeStore.setState({ reloadLoaded });
    try {
      bridge.write.mockResolvedValue({ summary: 'ok' });
      await sendChange('k1', { type: 'create', yaml: 'kind: ConfigMap', dryRun: true });
      expect(reloadLoaded).not.toHaveBeenCalled();
      await sendChange('k1', { type: 'delete', ref: pod });
      expect(reloadLoaded).toHaveBeenCalledWith('k1');
      bridge.write.mockRejectedValueOnce(new Error('refused'));
      reloadLoaded.mockClear();
      await sendChange('k1', { type: 'delete', ref: pod });
      expect(reloadLoaded).not.toHaveBeenCalled();
    } finally {
      useKubeTreeStore.setState({ reloadLoaded: original });
    }
  });

  it('reports what a drain did, and waits for the pods', async () => {
    dialogs.confirm.mockResolvedValueOnce(true);
    bridge.write.mockResolvedValueOnce({
      summary: 'Cordoned n1: 2 stopped.',
      details: ['stopped a/p1', 'stopped a/p2']
    });
    expect(await drainNode('k1', node)).toBe(true);
    const message = dialogs.alert.mock.calls[0][0].message;
    expect(message).toBe('Cordoned n1: 2 stopped.\nstopped a/p1\nstopped a/p2');
    const sent = bridge.write.mock.calls.at(-1)![0];
    expect(sent.action).toEqual({ type: 'drain', ref: node, waitSeconds: 120 });
    expect(sent.progressId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('gives a drain’s progress line by line, from the stream it chose, and lets it be stopped', async () => {
    dialogs.confirm.mockResolvedValueOnce(true);
    let listener: ((event: unknown) => void) | undefined;
    const off = vi.fn();
    bridge.onStreamEvent.mockImplementation(l => {
      listener = l;
      return off;
    });
    let stop: (() => void) | undefined;
    bridge.write.mockImplementationOnce(async ({ progressId }) => {
      listener?.({
        id: 'k1',
        streamId: progressId,
        kind: 'data',
        data: 'Cordoned n1.\nAsked a/p1 to leave.\n'
      });
      listener?.({ id: 'k1', streamId: 'someone-else', kind: 'data', data: 'not mine\n' });
      listener?.({ id: 'other', streamId: progressId, kind: 'data', data: 'not mine either\n' });
      stop?.();
      return { summary: 'Cordoned n1: 1 stopped.' };
    });
    const lines: string[] = [];
    const done = await drainNode('k1', node, {
      onLine: l => lines.push(l),
      onStart: s => (stop = s)
    });
    expect(done).toBe(true);
    expect(lines).toEqual(['Cordoned n1.', 'Asked a/p1 to leave.']);
    expect(bridge.streamStop).toHaveBeenCalledWith(
      'k1',
      bridge.write.mock.calls.at(-1)![0].progressId
    );
    expect(off).toHaveBeenCalled();
    // Shown in the tab, not in a dialog.
    expect(dialogs.alert).not.toHaveBeenCalled();
  });

  it('asks for the Secret’s name before changing one of its keys, and sends nothing else with it', async () => {
    const secret: KubeObjectRef = { ...pod, resource: 'secrets', kind: 'Secret', name: 'pg' };
    dialogs.confirm.mockResolvedValue(true);
    dialogs.prompt.mockResolvedValueOnce('pg');
    bridge.write.mockResolvedValueOnce({ summary: 'Set password in secret/pg.' });
    expect(await setSecretKey('k1', secret, 'password', 'new')).toBe(true);
    expect(bridge.write).toHaveBeenLastCalledWith({
      id: 'k1',
      action: { type: 'secret-set', ref: secret, key: 'password', value: 'new' },
      confirmName: 'pg'
    });
    const validator = dialogs.prompt.mock.calls.at(-1)![0].validator;
    expect(validator('pg').isValid).toBe(true);
    expect(validator('PG').isValid).toBe(false);

    // Backing out of the name sends nothing.
    bridge.write.mockClear();
    dialogs.prompt.mockResolvedValueOnce(null);
    expect(await deleteSecretKey('k1', secret, 'password')).toBe(false);
    expect(bridge.write).not.toHaveBeenCalled();
  });

  it('previews a Helm rollback, shows what it would do, then asks for the release’s name', async () => {
    dialogs.confirm.mockResolvedValue(true);
    dialogs.prompt.mockResolvedValueOnce('web');
    bridge.write
      .mockResolvedValueOnce({ summary: 'would apply 2', details: ['apply Deployment/shop/web'] })
      .mockResolvedValueOnce({ summary: 'Rolled web back.' });
    expect(await rollbackRelease('k1', 'shop', 'web', 1)).toBe(true);
    expect(bridge.write.mock.calls[0][0].action).toMatchObject({
      type: 'helm-rollback',
      dryRun: true
    });
    expect(dialogs.confirm.mock.calls.at(-1)![0].message).toContain('• apply Deployment/shop/web');
    expect(bridge.write.mock.calls[1][0]).toMatchObject({
      action: { type: 'helm-rollback', release: 'web', revision: 1, dryRun: false },
      confirmName: 'web'
    });
  });

  it('does not roll back when the preview is refused', async () => {
    bridge.write.mockRejectedValueOnce(new Error('has rollback hooks'));
    expect(await rollbackRelease('k1', 'shop', 'web', 1)).toBe(false);
    expect(bridge.write).toHaveBeenCalledTimes(1);
  });
});

describe('the object menu', () => {
  const labels = (ref: KubeObjectRef) =>
    kubeObjectMenu('k1', ref)
      .map(i => i.label)
      .filter(Boolean);

  it('offers what suits the kind of object', () => {
    expect(labels(pod)).toEqual(expect.arrayContaining(['Logs', 'Shell', 'Delete…']));
    expect(labels(pod)).not.toContain('Scale…');
    expect(labels(deployment)).toEqual(expect.arrayContaining(['Scale…', 'Restart', 'Delete…']));
    expect(labels(deployment)).not.toContain('Logs');
    expect(labels(node)).toEqual(expect.arrayContaining(['Cordon', 'Uncordon', 'Drain…']));
  });

  it('offers a Service or a pod as a database, even on a read-only cluster', () => {
    const service: KubeObjectRef = {
      group: '',
      version: 'v1',
      resource: 'services',
      kind: 'Service',
      name: 'db',
      namespace: 'a'
    };
    expect(labels(service)).toContain('Open as database…');
    expect(labels(pod)).toContain('Open as database…');
    expect(labels(deployment)).not.toContain('Open as database…');
    useKubeStore.setState({ clusters: [cluster({ readOnly: true })] });
    const item = kubeObjectMenu('k1', service).find(i => i.label === 'Open as database…');
    expect(item?.disabled).toBeUndefined();
  });

  it('keeps the changes visible but unavailable on a read-only cluster', () => {
    useKubeStore.setState({ clusters: [cluster({ readOnly: true })] });
    const items = kubeObjectMenu('k1', deployment);
    const changes = items.filter(i => /Scale|Restart|Delete/.test(i.label ?? ''));
    expect(changes).toHaveLength(3);
    for (const item of changes) {
      expect(item.disabled).toBe(true);
      expect(item.label).toMatch(/read-only/);
    }
    expect(items.find(i => i.label === 'Open')?.disabled).toBeUndefined();
  });
});
