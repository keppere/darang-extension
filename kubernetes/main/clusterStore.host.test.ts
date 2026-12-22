import { describe, it, expect } from 'vitest';
import { buildCluster, lockedCluster, toClusterConfig, validateDraft } from './clusterStore';
import { ImportSessions } from './importSessions';
import { parseKubeconfig } from './kubeconfig';

const PASTED = `
apiVersion: v1
kind: Config
current-context: prod
clusters:
  - { name: prod-c, cluster: { server: 'https://api.prod.example.com', certificate-authority-data: Q0E= } }
  - { name: local-c, cluster: { server: 'https://127.0.0.1:6443', certificate-authority-data: Q0E= } }
users:
  - { name: admin, user: { token: super-secret-token } }
  - name: eks
    user: { exec: { command: aws, args: [eks, get-token] } }
contexts:
  - { name: prod, context: { cluster: prod-c, user: admin, namespace: payments } }
  - { name: local, context: { cluster: local-c, user: eks } }
`;

const FROM_FILE = `
apiVersion: v1
kind: Config
clusters:
  - { name: c, cluster: { server: 'https://gke.example.com', certificate-authority-data: Q0E= } }
users:
  - { name: g, user: { auth-provider: { name: gcp } } }
contexts:
  - { name: gke, context: { cluster: c, user: g } }
`;

function setup() {
  const sessions = new ImportSessions();
  const pasted = sessions.put({
    doc: parseKubeconfig(PASTED),
    fromFile: false,
    label: 'Pasted kubeconfig'
  });
  const file = sessions.put({
    doc: parseKubeconfig(FROM_FILE),
    fromFile: true,
    path: '/home/me/.kube/gke.yaml',
    baseDir: '/home/me/.kube',
    label: 'gke.yaml'
  });
  return { sessions, pasted, file };
}

describe('validateDraft', () => {
  it('needs a name and a sane namespace and environment', () => {
    expect(() => validateDraft({ name: '  ' })).toThrow(/name/);
    expect(() => validateDraft({ name: 'x', defaultNamespace: 'Not_Valid' })).toThrow(/namespace/);
    expect(() => validateDraft({ name: 'x', environment: 'prod' as never })).toThrow(/environment/);
    expect(() =>
      validateDraft({ name: 'x', defaultNamespace: 'payments', environment: 'production' })
    ).not.toThrow();
  });
});

describe('buildCluster', () => {
  it('builds a sealed one-context cluster from an import, and starts production read-only', () => {
    const { sessions, pasted } = setup();
    const built = buildCluster(
      {
        name: 'prod-eks',
        import: { handle: pasted, contextName: 'prod' },
        environment: 'production'
      },
      sessions,
      undefined
    );
    expect(built.fields.contextName).toBe('prod');
    expect(built.fields.readOnly).toBe(true);
    expect(built.fields.linkedFile).toBeUndefined();
    expect(built.localOnly).toBe(false);
    expect(built.credentialsReplaced).toBe(true);
    // Only the chosen context made it into the sealed copy.
    const sealed = parseKubeconfig(built.fields.kubeconfig);
    expect(sealed.contexts).toHaveLength(1);
    expect(built.fields.kubeconfig).not.toContain('local-c');
  });

  it('is not read-only by default outside production, and an explicit choice wins', () => {
    const { sessions, pasted } = setup();
    const imp = { handle: pasted, contextName: 'prod' };
    expect(buildCluster({ name: 'a', import: imp }, sessions, undefined).fields.readOnly).toBe(
      false
    );
    expect(
      buildCluster(
        { name: 'a', import: imp, environment: 'production', readOnly: false },
        sessions,
        undefined
      ).fields.readOnly
    ).toBe(false);
  });

  it('keeps a loopback cluster on this device', () => {
    const { sessions, pasted } = setup();
    const built = buildCluster(
      { name: 'k3d', import: { handle: pasted, contextName: 'local' } },
      sessions,
      undefined
    );
    expect(built.localOnly).toBe(true);
  });

  it('links to the file when the auth goes stale, storing a home-relative path, and keeps the sealed copy', () => {
    const { sessions, file } = setup();
    const built = buildCluster(
      { name: 'gke', import: { handle: file, contextName: 'gke' } },
      sessions,
      undefined,
      { readFile: () => Buffer.from(''), home: '/home/me' }
    );
    expect(built.fields.linkedFile).toBe('~/.kube/gke.yaml');
    expect(built.fields.kubeconfig).toContain('gke.example.com');
  });

  it('lets the user override the importer: seal a link-by-default cluster', () => {
    const { sessions, file } = setup();
    const built = buildCluster(
      { name: 'gke', import: { handle: file, contextName: 'gke' }, credentialSource: 'sealed' },
      sessions,
      undefined
    );
    expect(built.fields.linkedFile).toBeUndefined();
  });

  it('refuses to link a pasted kubeconfig', () => {
    const { sessions, pasted } = setup();
    expect(() =>
      buildCluster(
        { name: 'x', import: { handle: pasted, contextName: 'prod' }, credentialSource: 'linked' },
        sessions,
        undefined
      )
    ).toThrow(/chosen from a file/);
  });

  it('needs an import for a new cluster, and a known context in it', () => {
    const { sessions, pasted } = setup();
    expect(() => buildCluster({ name: 'x' }, sessions, undefined)).toThrow(/Choose a kubeconfig/);
    expect(() =>
      buildCluster(
        { name: 'x', import: { handle: pasted, contextName: 'nope' } },
        sessions,
        undefined
      )
    ).toThrow(/no context named "nope"/);
    expect(() =>
      buildCluster(
        { name: 'x', import: { handle: 'expired', contextName: 'prod' } },
        sessions,
        undefined
      )
    ).toThrow(/no longer loaded/);
  });

  it('keeps the saved credentials on an edit without an import, and changes only what was sent', () => {
    const { sessions, pasted } = setup();
    const first = buildCluster(
      {
        name: 'a',
        import: { handle: pasted, contextName: 'prod' },
        color: 'red',
        environment: 'staging'
      },
      sessions,
      undefined
    );
    const edited = buildCluster(
      { name: 'renamed', defaultNamespace: 'checkout' },
      sessions,
      first.fields
    );
    expect(edited.credentialsReplaced).toBe(false);
    expect(edited.fields.kubeconfig).toBe(first.fields.kubeconfig);
    expect(edited.fields).toMatchObject({
      defaultNamespace: 'checkout',
      color: 'red',
      environment: 'staging',
      readOnly: false
    });
  });

  it('keeps the namespace on an edit that does not resend it, and clears it when sent empty', () => {
    const { sessions, pasted } = setup();
    const first = buildCluster(
      { name: 'a', import: { handle: pasted, contextName: 'prod' }, defaultNamespace: 'payments' },
      sessions,
      undefined
    );
    const recoloured = buildCluster({ name: 'a', color: 'blue' }, sessions, first.fields);
    expect(recoloured.fields.defaultNamespace).toBe('payments');
    const cleared = buildCluster({ name: 'a', defaultNamespace: '' }, sessions, first.fields);
    expect(cleared.fields.defaultNamespace).toBeUndefined();
  });

  it('seals a pasted kubeconfig whose auth would go stale, without being asked', () => {
    // The importer suggests linking for such auth only when there is a file to link to.
    const sessions = new ImportSessions();
    const handle = sessions.put({
      doc: parseKubeconfig(FROM_FILE),
      fromFile: false,
      label: 'Pasted kubeconfig'
    });
    const built = buildCluster(
      { name: 'gke', import: { handle, contextName: 'gke' } },
      sessions,
      undefined
    );
    expect(built.fields.linkedFile).toBeUndefined();
  });

  it('cannot link a cluster that was never imported from a file', () => {
    const { sessions, pasted } = setup();
    const first = buildCluster(
      { name: 'a', import: { handle: pasted, contextName: 'prod' } },
      sessions,
      undefined
    );
    expect(() =>
      buildCluster({ name: 'a', credentialSource: 'linked' }, sessions, first.fields)
    ).toThrow(/nothing to link to/);
  });
});

describe('toClusterConfig', () => {
  it('describes a cluster without a trace of its credentials', () => {
    const { sessions, pasted } = setup();
    const { fields } = buildCluster(
      { name: 'prod-eks', import: { handle: pasted, contextName: 'prod' } },
      sessions,
      undefined
    );
    const shown = toClusterConfig({ id: 'k1', name: 'prod-eks' }, fields);
    expect(shown).toMatchObject({
      id: 'k1',
      kind: 'kubernetes',
      contextName: 'prod',
      serverUrl: 'https://api.prod.example.com',
      authKind: 'token',
      defaultNamespace: 'payments',
      credentialSource: 'sealed'
    });
    const json = JSON.stringify(shown);
    expect(json).not.toContain('super-secret-token');
    expect(json).not.toContain('Q0E=');
    expect(shown).not.toHaveProperty('kubeconfig');
  });

  it('exposes the credential plugin command so the user can see what will run', () => {
    const { sessions, pasted } = setup();
    const { fields } = buildCluster(
      { name: 'k3d', import: { handle: pasted, contextName: 'local' } },
      sessions,
      undefined
    );
    expect(toClusterConfig({ id: 'k', name: 'k3d' }, fields).exec).toMatchObject({
      command: 'aws'
    });
  });

  it('marks a row it could not open as needing the master key', () => {
    expect(lockedCluster({ id: 'k', name: 'x' })).toMatchObject({
      decryptionRequired: true,
      readOnly: true,
      serverUrl: ''
    });
  });
});
