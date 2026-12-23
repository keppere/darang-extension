import { describe, it, expect } from 'vitest';
import { createHmac, randomBytes } from 'crypto';
import { utils } from 'ssh2';
import { generateTestKeyPair } from './testing/testKeys';
import { parseKnownHosts, parseSshConfig } from './openSshFiles';
import { fingerprintOf } from './hostKeys';

describe('parseSshConfig', () => {
  const config = `
# personal
Host web web-alias
  HostName web.example.com
  User deploy
  Port 2222
  IdentityFile ~/.ssh/web_ed25519

Host bastion
  HostName=bastion.example.com

Host db
  HostName 10.0.0.5
  ProxyJump bastion
  User root

Host *.internal !secret.internal
  User ops

Match host foo
  User nobody

Host *
  User fallback
  IdentityFile ~/.ssh/id_ed25519
  ProxyCommand nc %h %p
`;

  it('lists each concrete alias, never wildcard patterns', () => {
    expect(parseSshConfig(config).map(h => h.alias)).toEqual(['web', 'web-alias', 'bastion', 'db']);
  });

  it('takes the first value from any matching block, so Host * only fills gaps', () => {
    const [web, , bastion, db] = parseSshConfig(config);
    expect(web).toEqual({
      alias: 'web',
      host: 'web.example.com',
      port: 2222,
      user: 'deploy',
      identityFile: '~/.ssh/web_ed25519',
      proxyJump: undefined
    });
    expect(bastion).toMatchObject({ host: 'bastion.example.com', port: 22, user: 'fallback' });
    expect(db).toMatchObject({ host: '10.0.0.5', user: 'root', proxyJump: 'bastion' });
  });

  it('ignores Match blocks and never picks up commands to run', () => {
    const hosts = parseSshConfig(config);
    expect(hosts.some(h => h.user === 'nobody')).toBe(false);
    expect(JSON.stringify(hosts)).not.toContain('nc %h');
  });

  it('uses the alias as the host when there is no HostName', () => {
    expect(parseSshConfig('Host plain\n  User me')[0]).toMatchObject({
      alias: 'plain',
      host: 'plain',
      user: 'me'
    });
  });
});

describe('parseKnownHosts', () => {
  const key = generateTestKeyPair();
  const parsed = utils.parseKey(key.public);
  if (parsed instanceof Error) throw parsed;
  const blob = parsed.getPublicSSH();
  const b64 = blob.toString('base64');

  const hashed = (name: string) => {
    const salt = randomBytes(20);
    const mac = createHmac('sha1', salt).update(name).digest('base64');
    return `|1|${salt.toString('base64')}|${mac}`;
  };

  it('imports plain names, including [host]:port and comma lists', () => {
    const result = parseKnownHosts(
      `web.example.com,10.0.0.1 ssh-ed25519 ${b64}\n[db.example.com]:2222 ssh-ed25519 ${b64} comment`,
      []
    );
    expect(result.entries.map(e => `${e.host}:${e.port}`)).toEqual([
      'web.example.com:22',
      '10.0.0.1:22',
      'db.example.com:2222'
    ]);
    expect(result.entries[0]).toMatchObject({
      keyType: 'ssh-ed25519',
      fingerprint: fingerprintOf(blob)
    });
  });

  it('matches hashed names against the hosts Darang knows, the way OpenSSH does', () => {
    const text = [
      `${hashed('web.example.com')} ssh-ed25519 ${b64}`,
      `${hashed('[db.example.com]:2222')} ssh-ed25519 ${b64}`,
      `${hashed('unknown.example.com')} ssh-ed25519 ${b64}`
    ].join('\n');
    const result = parseKnownHosts(text, [
      { host: 'web.example.com', port: 22 },
      { host: 'DB.example.com', port: 2222 }
    ]);
    expect(result.entries.map(e => `${e.host}:${e.port}`)).toEqual([
      'web.example.com:22',
      'db.example.com:2222'
    ]);
    expect(result.hashedUnmatched).toBe(1);
  });

  it('skips a line whose key is not valid base64 instead of failing the import', () => {
    const result = parseKnownHosts(
      `bad.example.com ssh-ed25519 %%%not-base64%%%\nok ssh-ed25519 ${b64}`,
      []
    );
    expect(result.entries.map(e => e.host)).toEqual(['ok']);
    expect(result.skipped).toBe(1);
  });

  it('keeps revocations as keys to refuse, and skips certificate authorities and wildcards', () => {
    const result = parseKnownHosts(
      [
        `@cert-authority *.example.com ssh-ed25519 ${b64}`,
        `@revoked web.example.com ssh-ed25519 ${b64}`,
        `*.example.com ssh-ed25519 ${b64}`,
        'garbage'
      ].join('\n'),
      []
    );
    expect(result.entries).toEqual([]);
    expect(result.revoked.map(k => k.keyType)).toEqual(['ssh-ed25519']);
    expect(result.skipped).toBe(3);
  });
});
