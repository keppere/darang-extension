// ──────────────────────────────────────────────
// The SSH tools: look at a saved host the user's workspace offers, and run a command on it.
//
//   ssh_list, ssh_stat, ssh_monitor   METADATA (names, stats, resource use): always allowed, not audited.
//   ssh_read                          CONTENT of a file: needs the host's own data policy >= excerpts, audited.
//   ssh_exec                          CONTENT of command output, and the one tool that can change a host:
//                                     classified by `assessShellCommand`, judged by `ctx.authorize`.
//
// The broker opens the host (lazily, once per turn) and `sshAccess` bounds and redacts what comes back; the
// policy for what may be shown is the host's own (`resolveDataPolicy(…, 'ssh')`). Nothing here throws.
// ──────────────────────────────────────────────

import type { FileEntry, SshAgentMonitorResult } from '@ext/ssh/shared/types';
import { SshAccessError, type SshAccess } from './sshAccess';
import {
  assessShellCommand,
  isSensitivePath,
  type AgentTool,
  type AgentToolContext,
  type BrokerConnection,
  type ToolResult,
  auditedRead,
  blockedByPolicy,
  connectionProperty,
  inOrder,
  kindOffered,
  obj,
  oneLine,
  plural,
  posInt,
  shape,
  sourceLine,
  str,
  toolError,
  withSource
} from '@host/main/aiTools';
import type { AIDataPolicy } from '@shared/types/ai.types.js';
import { posix } from 'node:path';
import { allowsContent } from '@shared/utils/aiDataPolicy';
import { SSH_KIND_WORDS } from '@ext/ssh/shared/kindWords';

const CONNECTION = connectionProperty('ssh', SSH_KIND_WORDS);
const MAX_LIST_LINES = 200;

type Opened =
  | { ok: true; access: SshAccess; connection: BrokerConnection; policy: AIDataPolicy }
  | { ok: false; result: ToolResult };

async function open(args: Record<string, unknown>, ctx: AgentToolContext): Promise<Opened> {
  if (!ctx.broker) return { ok: false, result: toolError('No SSH host is available here.') };
  const opened = await ctx.broker.remote('ssh', str(args.connection) || undefined);
  return opened.ok ? opened : { ok: false, result: toolError(opened.error, 'host not available') };
}

/** A failed call on the host, as a result the model can act on. */
function sshFailure(err: unknown, path?: string): ToolResult {
  if (err instanceof SshAccessError) {
    const on = path ? ` (${oneLine(path)})` : '';
    switch (err.code) {
      case 'not-found':
        return toolError(
          `Not found${on}. Use ssh_list on the parent folder to see what exists.`,
          'not found'
        );
      case 'permission-denied':
        return toolError(
          `Permission denied${on}: the SSH user cannot read this. Do not try another path to get around it; tell the user.`,
          'permission denied'
        );
      case 'is-directory':
        return toolError(
          `That is a folder${on}. Use ssh_list to see what is in it.`,
          'is a folder'
        );
      case 'special-file':
        return toolError(
          `That is not a regular file${on} (a device, socket or pipe), so it is not read.`,
          'not a regular file'
        );
      case 'binary':
        return toolError(
          `That is a binary file${on}; only text files are read. ssh_stat gives its size and type.`,
          'binary file'
        );
      case 'needs-user':
        return toolError(
          `${err.message} Ask the user to connect this host once in Darang, then try again.`,
          'needs the user'
        );
      case 'closed':
        return toolError('The SSH session was closed. Try the call again.', 'session closed');
      case 'unreachable':
        return toolError(
          `The host could not be reached: ${err.message} Do not retry now; tell the user and ask them to check the host in Darang.`,
          'unreachable'
        );
      default:
        return toolError(`The call failed: ${err.message}`, 'failed');
    }
  }
  return toolError(`The call failed: ${oneLine((err as Error)?.message ?? err, 300)}`, 'failed');
}

const bytesText = (n: number): string =>
  n < 1024
    ? `${n} B`
    : n < 1024 * 1024
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1024 / 1024).toFixed(1)} MB`;

const modeText = (mode: number): string =>
  [6, 3, 0]
    .map(
      shift =>
        `${mode & (4 << shift) ? 'r' : '-'}${mode & (2 << shift) ? 'w' : '-'}${mode & (1 << shift) ? 'x' : '-'}`
    )
    .join('');

const kindChar = (kind: FileEntry['kind']): string =>
  ({ dir: 'd', file: '-', link: 'l', other: '?' })[kind];

const dateText = (ms: number): string => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

// ── metadata ──────────────────────────────────────────────

const sshList: AgentTool = {
  name: 'ssh_list',
  progressLabel: 'Listing a folder on a host',
  spec: {
    name: 'ssh_list',
    description:
      'List a folder on an SSH host: type, permissions, size, modified time, owner and name (names only, no file contents). Use it to find a file or see what a folder holds before reading anything.',
    parameters: obj(
      {
        ...CONNECTION,
        path: { type: 'string', description: 'An absolute folder path, e.g. /var/log.' }
      },
      ['path']
    )
  },
  available: ctx => kindOffered(ctx, 'ssh'),
  async execute(args, ctx) {
    const path = str(args.path);
    if (!path) return toolError('Pass the folder in "path".');
    const host = await open(args, ctx);
    if (!host.ok) return host.result;
    try {
      const listing = await host.access.list(path);
      const shown = listing.entries.slice(0, MAX_LIST_LINES);
      const rest = listing.total - shown.length;
      const lines = shown.map(
        e =>
          `${kindChar(e.kind)}${modeText(e.mode)} ${bytesText(e.size).padStart(9)} ${dateText(e.mtime)} ${oneLine(e.owner, 24).padEnd(8)} ${oneLine(e.name, 200)}${e.kind === 'link' ? ' (link)' : ''}`
      );
      if (rest > 0) {
        lines.push(
          `… ${plural(rest, 'more entry')} not shown (${listing.total} in total). Use ssh_exec with a pattern, or list a subfolder.`
        );
      }
      return {
        content: withSource(
          sourceLine(host.connection, `folder ${oneLine(listing.path)}`),
          lines.join('\n') || '(empty folder)'
        ),
        summary: `${listing.total} ${listing.total === 1 ? 'entry' : 'entries'}`
      };
    } catch (err) {
      return sshFailure(err, path);
    }
  }
};

const sshStat: AgentTool = {
  name: 'ssh_stat',
  progressLabel: 'Checking a path on a host',
  spec: {
    name: 'ssh_stat',
    description:
      'Say whether a path exists on an SSH host and what it is: type, size, modified time, permissions. Does not read the file.',
    parameters: obj({ ...CONNECTION, path: { type: 'string', description: 'An absolute path.' } }, [
      'path'
    ])
  },
  available: ctx => kindOffered(ctx, 'ssh'),
  async execute(args, ctx) {
    const path = str(args.path);
    if (!path) return toolError('Pass the path in "path".');
    const host = await open(args, ctx);
    if (!host.ok) return host.result;
    try {
      const stat = await host.access.stat(path);
      const source = sourceLine(host.connection);
      if (!stat.exists) {
        return {
          content: withSource(source, `${oneLine(stat.path)} does not exist.`),
          summary: 'does not exist'
        };
      }
      const kind = { dir: 'folder', file: 'file', link: 'symbolic link', other: 'special file' }[
        stat.kind
      ];
      return {
        content: withSource(
          source,
          `${oneLine(stat.path)}: ${kind}${stat.kind === 'link' ? ` (to a ${stat.linkTo ?? 'missing target'})` : ''}, ${bytesText(stat.size)}, modified ${dateText(stat.mtime)}, mode ${modeText(stat.mode)}`
        ),
        summary: kind
      };
    } catch (err) {
      return sshFailure(err, path);
    }
  }
};

function monitorText(
  result: Extract<SshAgentMonitorResult, { unsupported: false }>,
  commands: boolean
): string {
  const { info, sample } = result;
  const pct = (n: number) => `${n.toFixed(1)}%`;
  const lines = [
    `${info.os || 'unknown OS'}, kernel ${info.kernel}, ${info.arch}, ${plural(info.cpus, 'CPU')}`,
    `uptime ${Math.round(sample.uptimeSec / 3600)} h, load ${sample.load.map(l => l.toFixed(2)).join(' ')}`,
    `cpu ${pct(sample.cpu.total)} (user ${pct(sample.cpu.user)}, system ${pct(sample.cpu.system)}, iowait ${pct(sample.cpu.iowait)})`,
    `memory ${bytesText(sample.memory.used)} of ${bytesText(sample.memory.total)}, swap ${bytesText(sample.swap.used)} of ${bytesText(sample.swap.total)}`,
    `network in ${bytesText(sample.net.rxRate)}/s, out ${bytesText(sample.net.txRate)}/s`,
    'disks:',
    ...sample.disks
      .slice(0, 20)
      .map(
        d =>
          `  ${oneLine(d.mount, 80)} (${oneLine(d.filesystem, 60)}): ${bytesText(d.used)} of ${bytesText(d.total)} used, ${bytesText(d.available)} free`
      ),
    commands
      ? 'busiest processes (pid | user | cpu | mem | command):'
      : 'busiest processes (pid | user | cpu | mem; command lines are shared only when the user allows file and command content for this host):',
    ...sample.processes
      .slice(0, 10)
      .map(
        p =>
          `  ${p.pid} | ${oneLine(p.user, 20)} | ${p.cpu.toFixed(1)}% | ${p.mem.toFixed(1)}%${commands ? ` | ${oneLine(p.command, 120)}` : ''}`
      )
  ];
  return lines.join('\n');
}

const sshMonitor: AgentTool = {
  name: 'ssh_monitor',
  progressLabel: 'Taking a host reading',
  spec: {
    name: 'ssh_monitor',
    description:
      'One reading of an SSH host\'s health: OS, load, CPU, memory, swap, disks, network and its busiest processes. Use it for "is the server OK / what is using the disk or CPU".',
    parameters: obj({ ...CONNECTION })
  },
  available: ctx => kindOffered(ctx, 'ssh'),
  async execute(args, ctx) {
    const host = await open(args, ctx);
    if (!host.ok) return host.result;
    try {
      // Command lines are content: left out altogether (not masked) unless the user shares this host's content.
      const commands = allowsContent(host.policy);
      const result = await host.access.monitor({ commands });
      const source = sourceLine(host.connection);
      if (result.unsupported) {
        return {
          content: withSource(
            source,
            `Monitoring is not available on this host: ${oneLine(result.message, 300)}. ssh_exec with a command such as df -h can answer instead.`
          ),
          summary: 'unsupported',
          isError: true
        };
      }
      return {
        content: withSource(source, monitorText(result, commands)),
        summary: 'sample taken'
      };
    } catch (err) {
      return sshFailure(err);
    }
  }
};

// ── content ───────────────────────────────────────────────

const sshRead: AgentTool = {
  name: 'ssh_read',
  progressLabel: 'Reading a file on a host',
  spec: {
    name: 'ssh_read',
    description:
      'Read the start of a text file on an SSH host (a config, a log, a script). Binary files and folders are refused; secrets in the text are masked. The user shares file contents only when they allowed it for this host. Use ssh_list/ssh_stat first to find the file and see its size.',
    parameters: obj(
      {
        ...CONNECTION,
        path: { type: 'string', description: 'An absolute file path.' },
        maxBytes: {
          type: 'number',
          description:
            'How much to read from the start (default and most: what the user shares, 8 KB or 64 KB).'
        }
      },
      ['path']
    )
  },
  available: ctx => kindOffered(ctx, 'ssh') && !!ctx.authorize,
  async execute(args, ctx) {
    const path = str(args.path);
    if (!path) return toolError('Pass the file in "path".');
    // The same test the command classifier uses, wildcards included: a key or a shadow file is never read through here.
    if (isSensitivePath(posix.normalize(path)) || isSensitivePath(path)) {
      return toolError(
        `ssh_read does not read ${oneLine(path)}: it usually holds secrets (keys, credentials, tokens). Tell the user what you needed it for; do not try another path to the same content.`,
        'sensitive path'
      );
    }
    const host = await open(args, ctx);
    if (!host.ok) return host.result;
    if (!allowsContent(host.policy)) {
      return blockedByPolicy(
        'ssh_read',
        host.connection,
        host.policy,
        'file contents',
        'ssh_list and ssh_stat still work: they show names and sizes only.'
      );
    }
    const { connection, access, policy } = host;
    return auditedRead(
      ctx,
      {
        kind: 'ssh',
        connectionId: connection.id,
        tool: 'ssh_read',
        operation: `read ${path}`,
        summary: `Read ${oneLine(path, 120)} on ${connection.name}`
      },
      async () => {
        const requested = posInt(args.maxBytes);
        const file = await access.read(path, { maxBytes: requested });
        const shaped = shape(file.content, policy, {
          keep: 'head',
          requestedBytes: requested,
          more: 'Ask for a narrower slice with ssh_exec (head, sed -n, grep) if you need a later part.'
        });
        const cut = file.truncated || !!shaped.note;
        const notes = [
          file.truncated
            ? `[The file is longer than the ${bytesText(file.bytesRead)} read; the rest is not shown. ssh_stat gives its size; ssh_exec with tail, grep or sed -n reads a later part if the user allows commands.]`
            : '',
          shaped.note ?? ''
        ].filter(Boolean);
        return {
          result: {
            content: withSource(
              sourceLine(connection, `file ${oneLine(file.path)}`),
              [shaped.text, ...notes].join('\n')
            ),
            summary: `${bytesText(file.bytesRead)}${cut ? ' (cut)' : ''}`
          },
          detail: `${file.bytesRead} bytes`
        };
      },
      err => sshFailure(err, path)
    );
  }
};

const sshExec: AgentTool = {
  name: 'ssh_exec',
  progressLabel: 'Running a command on a host (may wait for your approval)',
  spec: {
    name: 'ssh_exec',
    description:
      'Run one command on an SSH host (no terminal, no input) and get its output. Use it when files and monitoring are not enough. A command that only looks (ls, df, tail, ps) runs without asking; anything else is shown to the user to approve, and they may decline. Explain what the command does before you ask to run it. Never run long-running or interactive commands (top, tail -f, watch, less, editors, ssh, sudo with a prompt). A timed-out command may keep running on older servers. If it was declined or refused, say so and do not retry it unasked.',
    parameters: obj(
      {
        ...CONNECTION,
        command: { type: 'string', description: "One command line, run by the host's shell." },
        timeoutSeconds: {
          type: 'number',
          description: 'Give up after this long (default 30, at most 120).'
        }
      },
      ['command']
    )
  },
  // Offered at read access too: a read-only command (df, tail, ls) runs freely, and the gate denies
  // a change with a message the model can relay.
  available: ctx => kindOffered(ctx, 'ssh') && !!ctx.authorize,
  async execute(args, ctx) {
    const command = typeof args.command === 'string' ? args.command.trim() : '';
    if (!command) return toolError('Pass the command in "command".');
    const host = await open(args, ctx);
    if (!host.ok) return host.result;
    if (!allowsContent(host.policy)) {
      return blockedByPolicy(
        'ssh_exec',
        host.connection,
        host.policy,
        'command output',
        'ssh_list, ssh_stat and ssh_monitor still work.'
      );
    }
    const { connection, access, policy } = host;
    const assessment = assessShellCommand(command);
    const timeoutSeconds = posInt(args.timeoutSeconds);
    return inOrder(ctx, () =>
      auditedRead(
        ctx,
        {
          kind: 'ssh',
          connectionId: connection.id,
          tool: 'ssh_exec',
          tier: assessment.risk,
          operation: command,
          summary: `${assessment.risk === 'read' ? 'Run' : 'Run (changes the host)'}: ${oneLine(command, 100)} on ${connection.name}${assessment.reason ? ` (${assessment.reason})` : ''}`
        },
        async () => {
          const out = await access.exec(command, {
            timeoutMs: timeoutSeconds ? timeoutSeconds * 1000 : undefined,
            signal: ctx.signal
          });
          const stdout = shape(out.stdout, policy, {
            keep: 'head',
            more: 'Narrow the command (grep, head, tail -n) to see the part you need.'
          });
          const stderr = shape(out.stderr, policy, {
            keep: 'head',
            more: 'Narrow the command to see the part you need.'
          });
          const notes = [stdout.note, stderr.note].filter((n): n is string => !!n);
          if (out.truncated.stdout || out.truncated.stderr) {
            notes.push(
              `[The command wrote more than the host session keeps (${bytesText(out.bytes.stdout)} on stdout, ${bytesText(out.bytes.stderr)} on stderr); the rest was dropped.]`
            );
          }
          if (out.timedOut) {
            notes.push(
              `[The command did not finish in time and was told to stop. On servers older than OpenSSH 7.9 a timed-out command can keep running on the host: check with ps before running it again.]`
            );
          }
          if (out.aborted)
            notes.push(
              '[The chat was stopped while the command was running; it may not have finished.]'
            );
          const status =
            out.exitCode !== null
              ? `exit code ${out.exitCode}`
              : out.signal
                ? `killed by ${out.signal}`
                : out.timedOut
                  ? 'timed out'
                  : 'did not finish';
          const body = [
            `command: ${oneLine(command, 300)}`,
            status,
            stdout.text ? `--- stdout ---\n${stdout.text}` : '(no output on stdout)',
            stderr.text ? `--- stderr ---\n${stderr.text}` : '',
            ...notes
          ].filter(Boolean);
          return {
            result: {
              content: withSource(sourceLine(connection), body.join('\n')),
              summary: status,
              isError: out.timedOut || out.aborted
            },
            detail: status,
            outcome: out.aborted ? 'cancelled' : 'ok'
          };
        },
        err => sshFailure(err)
      )
    );
  }
};

export const sshTools: AgentTool[] = [sshList, sshStat, sshMonitor, sshRead, sshExec];
