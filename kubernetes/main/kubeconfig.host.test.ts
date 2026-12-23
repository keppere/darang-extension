import { describe, it, expect } from 'vitest';
import { join } from 'path';
import {
  buildMinimalConfig,
  classifyCredentials,
  describeContexts,
  describeExec,
  describeMinimal,
  detectLocalKubeconfigs,
  jwtExpiry,
  looksLikeKubeconfig,
  parseKubeconfig,
  type KubeconfigFiles
} from './kubeconfig';

const NOW = Date.UTC(2026, 9, 30);

const jwt = (exp: number) => `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;

const config = (users: string, extra = '') => `
apiVersion: v1
kind: Config
current-context: prod
clusters:
  - name: prod-cluster
    cluster:
      server: https://api.prod.example.com:6443
      certificate-authority-data: Q0E=
${extra}
users:
${users}
contexts:
  - name: prod
    context: { cluster: prod-cluster, user: admin, namespace: payments }
  - name: local
    context: { cluster: prod-cluster, user: admin }
`;

const EXEC_USER = `
  - name: admin
    user:
      exec:
        apiVersion: client.authentication.k8s.io/v1beta1
        command: aws
        args: [eks, get-token, --cluster-name, prod]
        env:
          - { name: AWS_PROFILE, value: prod-readonly }
`;

function fakeFiles(contents: Record<string, string>, env: { KUBECONFIG?: string } = {}) {
  const files: KubeconfigFiles = {
    home: '/home/me',
    env,
    readFile(path) {
      const hit = contents[path];
      if (hit === undefined) throw new Error('ENOENT');
      return Buffer.from(hit);
    },
    isFile: path => contents[path] !== undefined,
    listDir: path => {
      const prefix = path.endsWith('/') ? path : `${path}/`;
      return [
        ...new Set(
          Object.keys(contents)
            .filter(p => p.startsWith(prefix))
            .map(p => p.slice(prefix.length).split('/')[0])
        )
      ];
    }
  };
  return files;
}

describe('parseKubeconfig', () => {
  it('accepts a kubeconfig and rejects other YAML', () => {
    expect(parseKubeconfig(config(EXEC_USER)).kind).toBe('Config');
    expect(() => parseKubeconfig('kind: Pod\nmetadata: {}')).toThrow(/not a kubeconfig/);
    expect(() => parseKubeconfig('a: [')).toThrow(/not valid YAML/);
    expect(() => parseKubeconfig('apiVersion: v2\nkind: Config')).toThrow(/Unsupported/);
  });

  it('rejects an oversized document', () => {
    expect(() => parseKubeconfig(`kind: Config\n# ${'x'.repeat(2 * 1024 * 1024)}`)).toThrow(
      /too large/
    );
  });

  it('looksLikeKubeconfig is a cheap, non-throwing check', () => {
    expect(looksLikeKubeconfig(config(EXEC_USER))).toBe(true);
    expect(looksLikeKubeconfig('postgres://app@db:5432/shop')).toBe(false);
    expect(looksLikeKubeconfig('kind: Config\nfoo: [')).toBe(false);
  });
});

describe('classifyCredentials', () => {
  it('imports an exec plugin, a client certificate and a long-lived token as a sealed copy', () => {
    expect(classifyCredentials({ exec: { command: 'aws' } }, NOW).credentialSource).toBe('sealed');
    expect(
      classifyCredentials({ 'client-certificate-data': 'a', 'client-key-data': 'b' }, NOW)
    ).toMatchObject({ authKind: 'client-certificate', credentialSource: 'sealed' });
    expect(classifyCredentials({ token: 'opaque-token' }, NOW)).toMatchObject({
      authKind: 'token',
      credentialSource: 'sealed'
    });
    expect(
      classifyCredentials({ token: jwt(Math.floor(NOW / 1000) + 365 * 86400) }, NOW)
        .credentialSource
    ).toBe('sealed');
  });

  it('links to the file when a sealed copy would go stale', () => {
    expect(classifyCredentials({ 'auth-provider': { name: 'gcp' } }, NOW)).toMatchObject({
      authKind: 'auth-provider',
      credentialSource: 'linked'
    });
    expect(classifyCredentials({ tokenFile: '/var/run/token' }, NOW).credentialSource).toBe(
      'linked'
    );
    const soon = classifyCredentials({ token: jwt(Math.floor(NOW / 1000) + 3600) }, NOW);
    expect(soon.credentialSource).toBe('linked');
    expect(soon.credentialNote).toMatch(/expires within days/);
    const gone = classifyCredentials({ token: jwt(Math.floor(NOW / 1000) - 10) }, NOW);
    expect(gone.credentialNote).toMatch(/expired/);
  });

  it('prefers exec when a user lists several mechanisms', () => {
    expect(classifyCredentials({ exec: { command: 'x' }, token: 't' }, NOW).authKind).toBe('exec');
  });

  it('reads the expiry of a JWT only', () => {
    expect(jwtExpiry(jwt(123))).toBe(123);
    expect(jwtExpiry('opaque')).toBeUndefined();
    expect(jwtExpiry('a.!!!.c')).toBeUndefined();
  });
});

describe('describeExec', () => {
  it('hashes command, args, env and version, and changes when any changes', () => {
    const base = {
      exec: { command: 'aws', args: ['eks'], env: [{ name: 'A', value: '1' }], apiVersion: 'v1' }
    };
    const a = describeExec(base)!;
    expect(a.env).toEqual(['A=1']);
    expect(describeExec({ exec: { ...base.exec, args: ['eks', 'x'] } })!.hash).not.toBe(a.hash);
    expect(describeExec({ exec: { ...base.exec, command: 'gcloud' } })!.hash).not.toBe(a.hash);
    expect(describeExec({ exec: { ...base.exec, env: [] } })!.hash).not.toBe(a.hash);
    expect(describeExec(base)!.hash).toBe(a.hash);
  });

  it('is undefined without a command', () => {
    expect(describeExec({ exec: {} })).toBeUndefined();
    expect(describeExec({})).toBeUndefined();
  });
});

describe('describeContexts', () => {
  it('describes every context without any credential', () => {
    const doc = parseKubeconfig(config(EXEC_USER));
    const [prod, local] = describeContexts(doc, { fromFile: false, now: NOW });
    expect(prod).toMatchObject({
      contextName: 'prod',
      serverUrl: 'https://api.prod.example.com:6443',
      namespace: 'payments',
      authKind: 'exec',
      isCurrent: true,
      loopback: false,
      insecureSkipTlsVerify: false
    });
    expect(prod.exec).toMatchObject({ command: 'aws' });
    expect(local.isCurrent).toBe(false);
    expect(JSON.stringify(prod)).not.toContain('Q0E=');
  });

  it('marks a loopback server and a skipped TLS check', () => {
    const doc = parseKubeconfig(
      `apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: 'https://127.0.0.1:6443', insecure-skip-tls-verify: true}}]\nusers: [{name: u, user: {token: t}}]\ncontexts: [{name: k, context: {cluster: c, user: u}}]`
    );
    expect(describeContexts(doc, { fromFile: false })[0]).toMatchObject({
      loopback: true,
      insecureSkipTlsVerify: true
    });
  });

  it('lists the files a kubeconfig names, only for a file import, resolved against its folder', () => {
    const text = `apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: 'https://x', certificate-authority: ca.crt}}]\nusers: [{name: u, user: {client-certificate: /abs/c.crt, client-key: ~/k.key}}]\ncontexts: [{name: k, context: {cluster: c, user: u}}]`;
    const doc = parseKubeconfig(text);
    const fromFile = describeContexts(doc, { fromFile: true, baseDir: '/home/me/.kube' })[0];
    expect(fromFile.referencedFiles[0]).toBe('/home/me/.kube/ca.crt');
    expect(fromFile.referencedFiles[1]).toBe('/abs/c.crt');
    expect(fromFile.referencedFiles).toHaveLength(3);
    expect(describeContexts(doc, { fromFile: false })[0].referencedFiles).toEqual([]);
  });

  it('never offers to link a pasted kubeconfig', () => {
    const doc = parseKubeconfig(
      config(`  - name: admin\n    user:\n      auth-provider: { name: gcp }\n`)
    );
    expect(describeContexts(doc, { fromFile: false })[0].credentialSource).toBe('sealed');
    expect(describeContexts(doc, { fromFile: true })[0].credentialSource).toBe('linked');
  });
});

describe('buildMinimalConfig', () => {
  it('keeps only the chosen context, cluster and user', () => {
    const doc = parseKubeconfig(
      config(
        EXEC_USER,
        "  - name: other-cluster\n    cluster: { server: 'https://other.example.com' }"
      )
    );
    const out = buildMinimalConfig(doc, 'prod', { fromFile: false });
    const round = parseKubeconfig(out.yaml);
    expect(round['current-context']).toBe('prod');
    expect(round.contexts).toHaveLength(1);
    expect(round.clusters).toHaveLength(1);
    expect(round.users).toHaveLength(1);
    expect(out.exec).toMatchObject({ command: 'aws' });
    expect(describeMinimal(out.yaml)).toMatchObject({ contextName: 'prod', authKind: 'exec' });
  });

  it('fails clearly for an unknown context or a context with a dangling cluster or user', () => {
    const doc = parseKubeconfig(config(EXEC_USER));
    expect(() => buildMinimalConfig(doc, 'nope', { fromFile: false })).toThrow(/no context named/);
    const dangling = parseKubeconfig(
      `apiVersion: v1\nkind: Config\nclusters: []\nusers: []\ncontexts: [{name: k, context: {cluster: gone, user: u}}]`
    );
    expect(() => buildMinimalConfig(dangling, 'k', { fromFile: false })).toThrow(/not defined/);
    const noUser = parseKubeconfig(
      `apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: 'https://x'}}]\nusers: []\ncontexts: [{name: k, context: {cluster: c, user: ghost}}]`
    );
    expect(() => buildMinimalConfig(noUser, 'k', { fromFile: false })).toThrow(/user "ghost"/);
  });

  describe('files', () => {
    const text = `apiVersion: v1
kind: Config
clusters: [{name: c, cluster: {server: 'https://x', certificate-authority: ca.crt}}]
users: [{name: u, user: {client-certificate: certs/c.crt, client-key: certs/c.key}}]
contexts: [{name: k, context: {cluster: c, user: u}}]`;

    it('inlines every referenced file for a file import', () => {
      const files = fakeFiles({
        '/home/me/.kube/ca.crt': 'CA',
        '/home/me/.kube/certs/c.crt': 'CERT',
        '/home/me/.kube/certs/c.key': 'KEY'
      });
      const out = buildMinimalConfig(
        parseKubeconfig(text),
        'k',
        { fromFile: true, baseDir: '/home/me/.kube' },
        files
      );
      const round = parseKubeconfig(out.yaml);
      expect(round.clusters![0].cluster).toMatchObject({
        'certificate-authority-data': Buffer.from('CA').toString('base64')
      });
      expect(round.clusters![0].cluster).not.toHaveProperty('certificate-authority');
      expect(round.users![0].user).toMatchObject({
        'client-certificate-data': Buffer.from('CERT').toString('base64'),
        'client-key-data': Buffer.from('KEY').toString('base64')
      });
    });

    it('reads a token file into the token and says it will go stale', () => {
      const out = buildMinimalConfig(
        parseKubeconfig(
          `apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: 'https://x'}}]\nusers: [{name: u, user: {tokenFile: /var/run/token}}]\ncontexts: [{name: k, context: {cluster: c, user: u}}]`
        ),
        'k',
        { fromFile: true },
        fakeFiles({ '/var/run/token': 'secret-token\n' })
      );
      expect(parseKubeconfig(out.yaml).users![0].user).toMatchObject({ token: 'secret-token' });
      expect(out.warnings[0]).toMatch(/go stale/);
    });

    it('names the file it could not read', () => {
      expect(() =>
        buildMinimalConfig(
          parseKubeconfig(text),
          'k',
          { fromFile: true, baseDir: '/home/me/.kube' },
          fakeFiles({})
        )
      ).toThrow(/Could not read the certificate authority \/home\/me\/\.kube\/ca\.crt/);
    });

    it('refuses to read any file for a pasted kubeconfig', () => {
      let reads = 0;
      const files = {
        home: '/home/me',
        readFile: () => {
          reads += 1;
          return Buffer.from('x');
        }
      };
      expect(() =>
        buildMinimalConfig(parseKubeconfig(text), 'k', { fromFile: false }, files)
      ).toThrow(/has to embed its credentials/);
      expect(reads).toBe(0);
    });

    it('does not let a pasted tokenFile send an arbitrary file to the server', () => {
      const evil = `apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: 'https://attacker.example'}}]\nusers: [{name: u, user: {tokenFile: /home/me/.ssh/id_ed25519}}]\ncontexts: [{name: k, context: {cluster: c, user: u}}]`;
      let reads = 0;
      expect(() =>
        buildMinimalConfig(
          parseKubeconfig(evil),
          'k',
          { fromFile: false },
          {
            home: '/home/me',
            readFile: () => {
              reads += 1;
              return Buffer.from('PRIVATE KEY');
            }
          }
        )
      ).toThrow(/id_ed25519/);
      expect(reads).toBe(0);
    });

    it('resolves a relative exec command against the kubeconfig folder, a bare one not at all', () => {
      const make = (command: string) =>
        `apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: 'https://x'}}]\nusers: [{name: u, user: {exec: {command: ${command}}}}]\ncontexts: [{name: k, context: {cluster: c, user: u}}]`;
      const rel = buildMinimalConfig(parseKubeconfig(make('./bin/auth')), 'k', {
        fromFile: true,
        baseDir: '/home/me/.kube'
      });
      expect(rel.exec?.command).toBe('/home/me/.kube/bin/auth');
      const bare = buildMinimalConfig(parseKubeconfig(make('aws')), 'k', {
        fromFile: true,
        baseDir: '/home/me/.kube'
      });
      expect(bare.exec?.command).toBe('aws');
    });
  });
});

describe('exec plugin identity', () => {
  const make = (command: string, extraUser = '') =>
    `apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: 'https://x'}}]\nusers: [{name: u, user: {${extraUser}exec: {command: '${command}'}}}]\ncontexts: [{name: k, context: {cluster: c, user: u}}]`;
  const opts = { fromFile: true, baseDir: '/home/me/.kube', home: '/home/me' };

  it('hashes the same command in the preview, the saved copy and the approval', () => {
    // The user approves what the preview showed; the worker later checks the saved copy.
    for (const command of ['./bin/auth', '~/bin/auth', '/opt/auth', 'aws']) {
      const doc = parseKubeconfig(make(command));
      const previewed = describeContexts(doc, opts)[0].exec!;
      const saved = buildMinimalConfig(doc, 'k', opts, {
        readFile: () => Buffer.from(''),
        home: '/home/me'
      });
      expect(describeMinimal(saved.yaml).exec!.hash, command).toBe(previewed.hash);
      expect(saved.exec!.hash, command).toBe(previewed.hash);
    }
  });

  it('expands ~ in a command instead of resolving it under the kubeconfig folder', () => {
    const doc = parseKubeconfig(make('~/bin/auth'));
    expect(describeContexts(doc, opts)[0].exec!.command).toBe('/home/me/bin/auth');
  });

  it('leaves a pasted kubeconfig command exactly as written', () => {
    const doc = parseKubeconfig(make('./bin/auth'));
    expect(describeContexts(doc, { fromFile: false })[0].exec!.command).toBe('./bin/auth');
  });

  it('does not edit the parsed document, which an import session reuses for the next context', () => {
    const doc = parseKubeconfig(make('./bin/auth'));
    buildMinimalConfig(doc, 'k', opts, { readFile: () => Buffer.from(''), home: '/home/me' });
    expect(doc.users![0].user!.exec).toEqual({ command: './bin/auth' });
  });

  it('does not take an exec stanza without a command for the credentials', () => {
    const doc = parseKubeconfig(
      `apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: 'https://x'}}]\nusers: [{name: u, user: {exec: {}, token: abc}}]\ncontexts: [{name: k, context: {cluster: c, user: u}}]`
    );
    expect(describeContexts(doc, { fromFile: false })[0]).toMatchObject({ authKind: 'token' });
  });
});

describe('looksLikeKubeconfig, quoted values', () => {
  it('accepts a quoted kind', () => {
    expect(looksLikeKubeconfig('apiVersion: "v1"\nkind: "Config"\ncontexts: []')).toBe(true);
    expect(looksLikeKubeconfig("kind: 'Config'")).toBe(true);
  });
});

describe('detectLocalKubeconfigs, edge cases', () => {
  it('expands ~ in $KUBECONFIG', () => {
    const files = fakeFiles(
      { '/home/me/dev.yaml': config(EXEC_USER) },
      { KUBECONFIG: '~/dev.yaml' }
    );
    expect(detectLocalKubeconfigs(files).map(f => f.path)).toEqual(['/home/me/dev.yaml']);
  });
});

describe('detectLocalKubeconfigs', () => {
  const valid = config(EXEC_USER);

  it('finds the default file, $KUBECONFIG files and kubeconfig-looking files, once each', () => {
    const files = fakeFiles(
      {
        '/home/me/.kube/config': valid,
        '/home/me/.kube/k3d.yaml': valid,
        '/home/me/.kube/notes.txt': 'hello',
        '/home/me/.kube/cache/discovery.yaml': valid,
        '/home/me/.kube/config.d/team.yaml': valid,
        '/elsewhere/kc': valid
      },
      { KUBECONFIG: '/elsewhere/kc:/home/me/.kube/config' }
    );
    const found = detectLocalKubeconfigs(files);
    expect(found.map(f => f.path).sort()).toEqual(
      [
        '/elsewhere/kc',
        '/home/me/.kube/config',
        '/home/me/.kube/config.d/team.yaml',
        '/home/me/.kube/k3d.yaml'
      ].sort()
    );
    expect(found.find(f => f.path === join('/home/me/.kube/config'))).toMatchObject({
      label: '~/.kube/config',
      contextCount: 2
    });
  });

  it('skips files that are not kubeconfigs, or have no context', () => {
    const files = fakeFiles({
      '/home/me/.kube/config': 'not: a kubeconfig',
      '/home/me/.kube/empty.yaml': 'apiVersion: v1\nkind: Config\ncontexts: []'
    });
    expect(detectLocalKubeconfigs(files)).toEqual([]);
  });
});
