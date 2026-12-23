import type { SshDraft } from './sshDraft';

const USER_HOST = /^(?:([^@\s:/]+)@)?(\[[^\]]+\]|[^@\s:/]+)(?::(\d+))?$/;

/**
 * `ssh://user@host:port`, an `ssh` command line (`-p`, `-l`, `-i` understood,
 * other options skipped), or a bare `user@host[:port]`.
 */
export function parseSsh(text: string): Partial<SshDraft> | null {
  const val = text.trim();
  if (/^ssh:\/\//i.test(val)) {
    try {
      const url = new URL(val.replace(/^ssh:/i, 'http:'));
      if (!url.hostname) return null;
      return withUser(
        { host: stripBrackets(url.hostname), port: url.port ? parseInt(url.port, 10) : 22 },
        url.username ? decodeURIComponent(url.username) : undefined
      );
    } catch {
      return null;
    }
  }

  if (/^ssh\s/i.test(val)) {
    // Quoted arguments keep their spaces: -i "C:\My Keys\id_ed25519".
    const args = (val.match(/"[^"]*"|'[^']*'|\S+/g) ?? [])
      .slice(1)
      .map(a => a.replace(/^(["'])(.*)\1$/, '$2'));
    let port: number | undefined;
    let user: string | undefined;
    let keyPath: string | undefined;
    let target: string | undefined;
    // Options that take a value, so the value isn't mistaken for the host.
    const withValue = new Set('BbcDEeFIiJLlmOopQRSWw'.split(''));
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg.startsWith('-') && arg.length > 1) {
        const flag = arg[1];
        const inline = arg.length > 2 ? arg.slice(2) : undefined;
        if (!withValue.has(flag)) continue;
        const value = inline ?? args[++i];
        if (flag === 'p') port = parseInt(value, 10);
        else if (flag === 'l') user = value;
        else if (flag === 'i') keyPath = value;
        continue;
      }
      // The first plain argument is the destination, and ssh still reads options after it; the next
      // plain argument starts the remote command.
      if (target) break;
      target = arg;
    }
    if (!target) return null;
    const m = target.match(USER_HOST);
    if (!m) return null;
    const draft: Partial<SshDraft> = {
      host: stripBrackets(m[2]),
      port: port && Number.isFinite(port) ? port : m[3] ? parseInt(m[3], 10) : 22
    };
    if (keyPath) draft.auth = { method: 'privateKey', privateKeyPath: keyPath };
    return withUser(draft, m[1] ?? user);
  }

  // A bare user@host needs the @: "db.internal" alone could be anything.
  if (!val.includes('@') || val.includes('://')) return null;
  const m = val.match(USER_HOST);
  if (!m || !m[1]) return null;
  return withUser({ host: stripBrackets(m[2]), port: m[3] ? parseInt(m[3], 10) : 22 }, m[1]);
}

function withUser(draft: Partial<SshDraft>, user: string | undefined): Partial<SshDraft> {
  return user ? { ...draft, user } : draft;
}

function stripBrackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

/** The picker's hint for a detected host: "SSH host me@box:2222". */
export function describeSshDraft({ user, host, port }: Partial<SshDraft>): string {
  return `SSH host ${user ? `${user}@` : ''}${host}${port && port !== 22 ? `:${port}` : ''}`;
}
