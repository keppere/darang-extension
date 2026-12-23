// ──────────────────────────────────────────────
// How risky is a shell command?
//
// The assistant may run commands on remote hosts and inside pods. A command that only looks (ls, df,
// tail a log) can run without asking; anything else needs the user. This is a conservative
// classifier, not a sandbox: the rule is "read only when we can fully see that it is read-only".
// Anything we cannot parse, anything with an expansion or a redirect, and every command we do not
// know is at least a `write`. A destructive word anywhere in the text makes it `destructive`, even
// in a place we could not analyse, so `ls; rm -rf /` and `ls $(rm -rf /)` are both caught.
// ──────────────────────────────────────────────

import { kindShellClassifier } from '@host/shared/kinds/registry';
import {
  SHELL_RISK_RANK as RANK,
  type ShellAssessment,
  type ShellRisk
} from '@host/shared/shellRisk';

export type { ShellAssessment, ShellRisk };

const worst = (a: ShellRisk, b: ShellRisk): ShellRisk => (RANK[a] >= RANK[b] ? a : b);

/** Commands that only look, when their flags are harmless (checked per command below). */
const READ_COMMANDS = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'wc',
  'df',
  'du',
  'free',
  'uptime',
  'uname',
  'whoami',
  'id',
  'hostname',
  'date',
  'pwd',
  'stat',
  'file',
  'ps',
  'lsblk',
  'lscpu',
  'lsmem',
  'lsof',
  'ss',
  'netstat',
  'grep',
  'egrep',
  'fgrep',
  'zgrep',
  'sort',
  'uniq',
  'cut',
  'tr',
  'nl',
  'basename',
  'dirname',
  'realpath',
  'readlink',
  'which',
  'type',
  'echo',
  'printf',
  'true',
  'false',
  'jq',
  'column',
  'less',
  'more',
  'dmesg',
  'journalctl',
  'nproc',
  'vmstat',
  'iostat',
  'mpstat',
  'pidstat',
  'sar',
  'lsmod',
  'lspci',
  'lsusb',
  'getent',
  'locale',
  'timedatectl',
  'hostnamectl',
  'last',
  'lastlog',
  'w',
  'who',
  'users',
  'groups',
  'tty',
  'sha256sum',
  'md5sum',
  'find',
  'ip',
  'systemctl',
  'docker',
  'crictl',
  'top'
]);

/** Commands that destroy data or take a machine down, whatever their flags. */
const DESTRUCTIVE_COMMANDS = new Set([
  'rm',
  'rmdir',
  'dd',
  'shred',
  'wipefs',
  'mkfs',
  'fdisk',
  'sfdisk',
  'parted',
  'shutdown',
  'reboot',
  'halt',
  'poweroff',
  'init',
  'telinit',
  'kill',
  'killall',
  'pkill',
  'truncate',
  'userdel',
  'groupdel',
  'mkswap',
  'swapoff',
  'mount',
  'umount',
  'iptables',
  'ip6tables',
  'nft',
  'ufw',
  'firewall-cmd',
  'chattr',
  'crontab',
  'passwd',
  'visudo',
  'unlink'
]);

/**
 * The ones that are still destructive when found where the parser did not look. A smaller set than
 * above: `passwd` or `mount` also name files and flags, and a false alarm there only asks, but these
 * are the commands whose miss does harm.
 */
const HIDDEN_DESTRUCTIVE = new Set([
  'rm',
  'dd',
  'shred',
  'wipefs',
  'mkfs',
  'fdisk',
  'parted',
  'shutdown',
  'reboot',
  'halt',
  'poweroff',
  'kill',
  'killall',
  'pkill',
  'truncate',
  'iptables',
  'ip6tables',
  'nft',
  'ufw',
  'firewall-cmd',
  'userdel',
  'groupdel',
  'crontab',
  'unlink'
]);
const isHiddenDestructive = (word: string) => HIDDEN_DESTRUCTIVE.has(word) || /^mkfs\./.test(word);

/** Prefix-matched: mkfs.ext4, mkfs.xfs … */
const isDestructiveWord = (word: string) =>
  DESTRUCTIVE_COMMANDS.has(word) || /^mkfs(\.|$)/.test(word);

/** Wrappers that run another command: classify what they run. */
const WRAPPERS = new Set([
  'sudo',
  'doas',
  'su',
  'nohup',
  'time',
  'nice',
  'ionice',
  'env',
  'command',
  'builtin',
  'timeout',
  'stdbuf',
  'watch',
  'exec',
  'busybox'
]);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ash', 'csh', 'tcsh']);
/** Interpreters run whatever code they are given, so they are as dangerous as the code might be. */
const INTERPRETER =
  /^(python[\d.]*|perl\d*|ruby\d*|node(js)?|deno|bun|php\d*|lua(jit)?\d*|tclsh|expect|osascript|pwsh|powershell|rscript|julia|groovy|jshell)$/i;
/** Commands that run text or other commands: never a read. */
const CODE_RUNNERS = new Set(['xargs', 'eval', 'source', '.']);

/** Directories a command may be named from and still count as the system's own. */
const SYSTEM_BIN = /^\/(?:usr\/(?:local\/)?)?s?bin\/[^/]+$/;

/** Where a plain `cat` already means a secret was read. */
const SENSITIVE_PATH =
  /(^|\/)(\.ssh|\.aws|\.gnupg|\.kube|\.docker\/config\.json|\.netrc|\.pgpass|\.my\.cnf|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)|authorized_keys|shadow-?|gshadow-?|sudoers(\.d)?|\.env(\.[\w.-]+)?|credentials(\.\w+)?|kubeconfig|secrets?)(\/|$)|\/var\/run\/secrets|\/proc\/[^/]+\/environ/i; // footprint-ignore: OpenSSH's key folder

/** Names a glob in a path could expand to that are secrets. */
const SENSITIVE_NAMES = [
  '.ssh', // footprint-ignore: OpenSSH's key folder
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.netrc',
  '.pgpass',
  '.my.cnf',
  '.git-credentials',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'authorized_keys',
  'shadow',
  'gshadow',
  'sudoers',
  '.env',
  'credentials',
  'kubeconfig',
  'secrets',
  'secret',
  'environ'
];
const GLOB_CHARS = /[*?[]/;

/** One path segment with wildcards, as a regular expression (null when it does not compile). */
function globSegmentToRegExp(segment: string): RegExp | null {
  let source = '';
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (c === '*') source += '[^/]*';
    else if (c === '?') source += '.';
    else if (c === '[') {
      const end = segment.indexOf(']', i + 2);
      if (end === -1) return null;
      source += segment.slice(i, end + 1);
      i = end;
    } else source += c.replace(/[.+^${}()|\\/]/g, '\\$&');
  }
  try {
    return new RegExp(`^${source}$`, 'i');
  } catch {
    return null;
  }
}

/**
 * Whether a path (as the shell will expand it) is, or may expand to, a place that holds secrets. A path
 * with wildcards is judged by what it could match: `/etc/sh*`, `~/.s?h/id_*`. A segment of
 * only `*` matches everything and so is not suspect by itself (`/var/lib/docker/*`).
 */
export function isSensitivePath(path: string): boolean {
  if (SENSITIVE_PATH.test(path)) return true;
  if (!GLOB_CHARS.test(path)) return false;
  for (const segment of path.split('/')) {
    if (!GLOB_CHARS.test(segment)) continue;
    const literal = segment.replace(/\[[^\]]*\]|[*?]/g, '');
    if (literal.length < 1 && !segment.startsWith('.')) continue;
    const re = globSegmentToRegExp(segment);
    if (!re) return true; // cannot tell what it matches: fail closed
    if (SENSITIVE_NAMES.some(name => re.test(name))) return true;
  }
  return false;
}

/** An argument that is, or carries after `=`, a sensitive path. */
const isSensitiveArg = (arg: string): boolean =>
  isSensitivePath(arg) || (arg.includes('=') && isSensitivePath(arg.slice(arg.indexOf('=') + 1)));

interface Segment {
  words: string[];
}

interface Parsed {
  segments: Segment[];
  /** Redirects, substitution, expansions, grouping, comments, $-quoting: anything we cannot follow. */
  unsafeSyntax: string[];
  /** Quoted text seen anywhere, to catch a destructive word hidden in `sh -c '…'`. */
  quoted: string[];
  unterminated: boolean;
}

/** Unsafe kinds that only redirect a stream: the words around them are still seen as commands. */
const STREAM_ONLY = new Set(['output redirect', 'input redirect or heredoc']);

/** The text of an ANSI-C `$'…'` string, escapes decoded as far as we can. */
function decodeAnsiC(body: string): string {
  return body.replace(
    /\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|[\s\S])/g,
    (_m, code: string) => {
      if (/^[xuU]/.test(code) && code.length > 1) {
        return String.fromCodePoint(parseInt(code.slice(1), 16));
      }
      if (/^[0-7]+$/.test(code)) return String.fromCharCode(parseInt(code, 8) & 0xff);
      const simple: Record<string, string> = {
        n: '\n',
        t: '\t',
        r: '\r',
        a: '\x07',
        b: '\b',
        e: '\x1b'
      };
      return simple[code] ?? code;
    }
  );
}

/** A small shell tokenizer: segments split by `; && || | &` and newlines, words unquoted. */
function parse(input: string): Parsed {
  const segments: Segment[] = [{ words: [] }];
  const unsafe = new Set<string>();
  const quoted: string[] = [];
  let word = '';
  let hasWord = false;
  let i = 0;

  const pushWord = () => {
    if (hasWord) segments[segments.length - 1].words.push(word);
    word = '';
    hasWord = false;
  };
  const newSegment = () => {
    pushWord();
    if (segments[segments.length - 1].words.length > 0) segments.push({ words: [] });
  };
  const bail = (): Parsed => ({
    segments,
    unsafeSyntax: [...unsafe],
    quoted,
    unterminated: true
  });

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (ch === '\\') {
      if (next === '\n') {
        i += 2;
        continue;
      }
      word += next ?? '';
      hasWord = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      const end = input.indexOf("'", i + 1);
      if (end === -1) return bail();
      const text = input.slice(i + 1, end);
      word += text;
      quoted.push(text);
      hasWord = true;
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let text = '';
      let closed = false;
      while (j < input.length) {
        const c = input[j];
        if (c === '\\' && j + 1 < input.length) {
          text += input[j + 1];
          j += 2;
          continue;
        }
        if (c === '"') {
          closed = true;
          break;
        }
        if (c === '`') unsafe.add('backtick');
        if (c === '$' && input[j + 1] === '(') unsafe.add('command substitution');
        else if (
          c === '$' &&
          j + 1 < input.length &&
          input[j + 1] !== '"' &&
          !/\s/.test(input[j + 1])
        )
          unsafe.add('a variable or expansion');
        text += c;
        j++;
      }
      if (!closed) return bail();
      word += text;
      quoted.push(text);
      hasWord = true;
      i = j + 1;
      continue;
    }
    if (ch === '$') {
      if (next === "'") {
        // ANSI-C quoting: `\'` inside it does NOT end the string, unlike everywhere else.
        unsafe.add('$-quoting');
        let j = i + 2;
        while (j < input.length && input[j] !== "'") j += input[j] === '\\' ? 2 : 1;
        if (j >= input.length) return bail();
        const text = decodeAnsiC(input.slice(i + 2, j));
        word += text;
        quoted.push(text);
        hasWord = true;
        i = j + 1;
        continue;
      }
      if (next === '"') {
        // Locale quoting: read the double-quoted string that follows as usual.
        unsafe.add('$-quoting');
        i++;
        continue;
      }
      if (next === '(') {
        unsafe.add('command substitution');
        newSegment();
        i += 2;
        continue;
      }
      if (next !== undefined && !/\s/.test(next)) unsafe.add('a variable or expansion');
      word += ch;
      hasWord = true;
      i++;
      continue;
    }
    if (ch === '`') {
      unsafe.add('backtick');
      newSegment();
      i++;
      continue;
    }
    if ((ch === '<' || ch === '>') && next === '(') {
      unsafe.add('process substitution');
      newSegment();
      i += 2;
      continue;
    }
    if (ch === '>' || ch === '<') {
      unsafe.add(ch === '>' ? 'output redirect' : 'input redirect or heredoc');
      i++;
      continue;
    }
    if (ch === '#' && !hasWord) {
      // A comment runs to the end of the line. Its text is not run, but it is how a quote is hidden
      // from a tokenizer that does not know about it, so it is never "just a read".
      unsafe.add('a comment');
      const end = input.indexOf('\n', i);
      i = end === -1 ? input.length : end;
      continue;
    }
    if (ch === '\n' || ch === ';') {
      newSegment();
      i++;
      continue;
    }
    if (ch === '&' || ch === '|') {
      newSegment();
      i += next === ch ? 2 : 1;
      continue;
    }
    if (/\s/.test(ch)) {
      pushWord();
      i++;
      continue;
    }
    if (ch === '(' || ch === ')' || ch === '{' || ch === '}') {
      unsafe.add('grouping');
      newSegment();
      i++;
      continue;
    }
    word += ch;
    hasWord = true;
    i++;
  }
  pushWord();
  return {
    segments: segments.filter(s => s.words.length > 0),
    unsafeSyntax: [...unsafe],
    quoted,
    unterminated: false
  };
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** The command word of a segment and its arguments, skipping VAR=value prefixes. */
function commandOf(
  words: string[]
): { cmd: string; raw: string; args: string[]; assigned: boolean } | null {
  let k = 0;
  while (k < words.length && ASSIGNMENT.test(words[k])) k++;
  if (k >= words.length) return null;
  const raw = words[k];
  const cmd = raw.replace(/^.*\//, ''); // /bin/rm → rm
  return { cmd, raw, args: words.slice(k + 1), assigned: k > 0 };
}

// ── per-command options ─────────────────────────────────────────────────────

/**
 * What a command may be given and still only look. `allow`: an option not named here is not known to be
 * read-only (a long option must be spelled in full: `--vacuum-t` is NOT accepted as `--vacuum-time`,
 * because the real command accepts any unambiguous prefix and we cannot tell which one it means).
 * `deny`: the options that write or never end, matched by any prefix of the long name and anywhere in a
 * cluster of short ones.
 */
interface OptionSpec {
  allow?: { short: string; valueShort?: string; long: string[]; valueLong?: string[] };
  deny?: { short: string; long: string[] };
  /** Most operands the command may have (`uniq a b` writes the file `b`). */
  maxOperands?: number;
  /** Every operand must match (`date +%s` reads, `date 010100002020` sets the clock). */
  operand?: RegExp;
}

const OPTION_SPECS: Record<string, OptionSpec> = {
  sort: {
    allow: {
      short: 'bcCdfghiMmnRrsuVz',
      valueShort: 'ktS',
      long: [
        'reverse',
        'numeric-sort',
        'unique',
        'ignore-case',
        'human-numeric-sort',
        'version-sort',
        'month-sort',
        'general-numeric-sort',
        'stable',
        'zero-terminated',
        'dictionary-order',
        'ignore-leading-blanks',
        'ignore-nonprinting',
        'check',
        'merge',
        'random-sort',
        'debug',
        'version',
        'help'
      ],
      valueLong: ['key', 'field-separator', 'sort', 'buffer-size']
    }
  },
  uniq: {
    allow: {
      short: 'cdDiuz',
      valueShort: 'fsw',
      long: [
        'count',
        'repeated',
        'all-repeated',
        'ignore-case',
        'unique',
        'zero-terminated',
        'group',
        'version',
        'help'
      ],
      valueLong: ['skip-fields', 'skip-chars', 'check-chars']
    },
    maxOperands: 1
  },
  journalctl: {
    allow: {
      short: 'bkmqrxaelh',
      valueShort: 'unptgFDNoSUcM',
      long: [
        'no-pager',
        'no-tail',
        'no-hostname',
        'quiet',
        'reverse',
        'merge',
        'catalog',
        'all',
        'full',
        'utc',
        'dmesg',
        'system',
        'user',
        'boot',
        'list-boots',
        'disk-usage',
        'pager-end',
        'show-cursor',
        'case-sensitive',
        'since',
        'until',
        'unit',
        'user-unit',
        'lines',
        'priority',
        'identifier',
        'grep',
        'output',
        'output-fields',
        'field',
        'facility',
        'directory',
        'file',
        'cursor',
        'after-cursor',
        'machine',
        'namespace',
        'help',
        'version'
      ],
      valueLong: [
        'since',
        'until',
        'unit',
        'user-unit',
        'lines',
        'priority',
        'identifier',
        'grep',
        'output',
        'output-fields',
        'field',
        'facility',
        'directory',
        'file',
        'cursor',
        'after-cursor',
        'machine',
        'namespace'
      ]
    }
  },
  date: {
    allow: {
      short: 'uR',
      valueShort: 'dfrI',
      long: [
        'utc',
        'universal',
        'rfc-email',
        'iso-8601',
        'rfc-3339',
        'debug',
        'resolution',
        'help',
        'version'
      ],
      valueLong: ['date', 'reference', 'file']
    },
    operand: /^\+/
  },
  hostname: {
    allow: {
      short: 'adfisyAv',
      long: [
        'alias',
        'domain',
        'fqdn',
        'long',
        'ip-address',
        'all-ip-addresses',
        'all-fqdns',
        'short',
        'yp',
        'nis',
        'verbose',
        'help',
        'version'
      ]
    },
    maxOperands: 0
  },
  ss: {
    allow: {
      short: 'tuwxanlpeoOsrHbimQ460dhVSTZz',
      valueShort: 'Af',
      long: [
        'tcp',
        'udp',
        'raw',
        'unix',
        'all',
        'numeric',
        'listening',
        'processes',
        'extended',
        'options',
        'summary',
        'resolve',
        'no-header',
        'info',
        'memory',
        'dccp',
        'sctp',
        'vsock',
        'packet',
        'tipc',
        'context',
        'contexts',
        'oneline',
        'family',
        'query',
        'help',
        'version'
      ],
      valueLong: ['family', 'query']
    }
  },
  sar: { deny: { short: 'o', long: [] } },
  tail: { deny: { short: 'fF', long: ['follow', 'retry'] } },
  file: { deny: { short: 'C', long: ['compile'] } },
  lastlog: { deny: { short: 'CS', long: ['clear', 'set'] } },
  dmesg: {
    deny: {
      short: 'cCnDEwW',
      long: [
        'clear',
        'read-clear',
        'console-off',
        'console-on',
        'console-level',
        'follow',
        'follow-new'
      ]
    }
  }
};

/** Why `args` are not known to be read-only for `cmd` (undefined when they are). */
function checkOptions(cmd: string, args: string[]): string | undefined {
  const spec = OPTION_SPECS[cmd];
  if (!spec) return undefined;
  const operands: string[] = [];
  const unknown = (arg: string) => `\`${cmd} ${arg}\` is not an option known to be read-only`;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith('-') || arg === '-') {
      operands.push(arg);
      continue;
    }
    if (arg.startsWith('--')) {
      const name = arg.slice(2).split('=')[0];
      if (spec.deny) {
        if (name && spec.deny.long.some(l => l.startsWith(name)))
          return `\`${cmd} ${arg}\` writes, changes the system or never ends`;
        continue;
      }
      const allow = spec.allow;
      if (!allow) continue;
      if (allow.long.includes(name)) {
        if (
          allow.valueLong?.includes(name) &&
          !arg.includes('=') &&
          args[i + 1] &&
          !args[i + 1].startsWith('-')
        )
          i++;
        continue;
      }
      return cmd === 'sort' && /^(o|ou|out|outp|outpu|output)$/.test(name)
        ? '`sort --output` writes a file'
        : unknown(arg);
    }
    // short options, possibly clustered, possibly with a glued value
    for (let k = 1; k < arg.length; k++) {
      const c = arg[k];
      if (spec.deny) {
        if (spec.deny.short.includes(c))
          return `\`${cmd} -${c}\` writes, changes the system or never ends`;
        continue;
      }
      const allow = spec.allow;
      if (!allow) continue;
      if (allow.valueShort?.includes(c)) {
        if (k === arg.length - 1 && args[i + 1] && !args[i + 1].startsWith('-')) i++;
        break;
      }
      if (allow.short.includes(c) || (/\d/.test(c) && /\d/.test(allow.short))) continue;
      return cmd === 'sort' && c === 'o' ? '`sort -o` writes a file' : unknown(arg);
    }
  }
  if (spec.maxOperands !== undefined && operands.length > spec.maxOperands) {
    return `\`${cmd}\` with ${operands.length > 1 ? 'that many' : 'an'} operand${operands.length > 1 ? 's' : ''} writes or changes something`;
  }
  const badOperand = spec.operand ? operands.find(o => !spec.operand!.test(o)) : undefined;
  if (badOperand !== undefined) return `\`${cmd} ${badOperand}\` changes something`;
  return undefined;
}

// ── one command ─────────────────────────────────────────────────────────────

const risky = (risk: ShellRisk, reason: string): ShellAssessment => ({ risk, reason });

/** `ip`: objects and verbs that only look. Anything that adds, removes, runs or batches is not a read. */
function assessIp(args: string[]): ShellAssessment | undefined {
  if (args.some(a => /^-b$|^-b[^r]|^--?batch/.test(a))) {
    return risky('destructive', '`ip -batch` runs a file of commands');
  }
  const words = args.filter(a => !a.startsWith('-'));
  if (words.includes('exec')) {
    return risky('destructive', '`ip … exec` runs a command in a network namespace');
  }
  if (
    words.some(w =>
      /^(add|del|delete|set|flush|change|replace|append|prepend|save|restore|monitor|attach|detach|pin|unpin)$/.test(
        w
      )
    )
  ) {
    return risky('write', 'changes network configuration');
  }
  const objects =
    /^(a|addr|address|r|route|l|link|n|neigh|neighbor|neighbour|s|stats?|maddr|maddress|rule|netns|tunnel|vrf|help|-s)$/;
  if (words.length && !words.some(w => objects.test(w))) {
    return risky('write', 'changes network configuration');
  }
  if (words.includes('netns') && !words.some(w => /^(list|identify|pids|ls|show)$/.test(w))) {
    return risky('write', 'changes network configuration');
  }
  // iproute2 accepts any prefix of a verb (`ip link s eth0 down` is `set`), so only the exact reading
  // verbs count; a bare object means "show".
  if (words.length >= 2 && !/^(show|list|lst|ls|get|help)$/.test(words[1])) {
    return risky('write', 'changes network configuration');
  }
  return undefined;
}

/** One command, wrappers unwrapped. */
function assessCommand(words: string[], depth = 0): ShellAssessment {
  const parsed = commandOf(words);
  if (!parsed) return { risk: 'read', reason: '' };
  const { cmd, raw, args, assigned } = parsed;
  const flags = args.filter(a => a.startsWith('-'));
  const operands = args.filter(a => !a.startsWith('-'));
  const has = (...f: string[]) =>
    flags.some(x => f.includes(x) || f.some(y => y.length > 2 && x.startsWith(`${y}=`)));
  const shortFlag = (letter: string) =>
    flags.some(x => /^-[A-Za-z]+$/.test(x) && x.includes(letter));

  if (isDestructiveWord(cmd)) {
    return { risk: 'destructive', reason: `\`${cmd}\` can destroy data or take the machine down` };
  }
  if (SHELLS.has(cmd) || INTERPRETER.test(cmd)) {
    return {
      risk: 'destructive',
      reason: `starts ${SHELLS.has(cmd) ? 'a shell' : 'an interpreter'} (\`${cmd}\`), which can run anything`
    };
  }
  if (CODE_RUNNERS.has(cmd)) {
    return { risk: 'destructive', reason: `\`${cmd}\` runs commands that cannot be checked` };
  }

  // `env` and `printenv` with nothing to run list the environment, which often holds secrets.
  if (cmd === 'printenv') {
    return { risk: 'write', reason: 'prints environment variables, which often hold secrets' };
  }

  if (WRAPPERS.has(cmd) && depth < 4) {
    // sudo -u bob rm x: skip flags (and a flag's value for the common ones) to reach the command.
    let rest = args.slice();
    while (rest.length && (rest[0].startsWith('-') || ASSIGNMENT.test(rest[0]))) {
      const takesValue = ['-u', '-g', '-n', '-k', '-s', '-p', '-C', '-t', '-c'].includes(rest[0]);
      rest = rest.slice(takesValue ? 2 : 1);
    }
    if (cmd === 'timeout') rest = rest.slice(1);
    if (cmd === 'env' && rest.length === 0) {
      return { risk: 'write', reason: 'prints environment variables, which often hold secrets' };
    }
    const inner = assessCommand(rest, depth + 1);
    return {
      risk: worst(inner.risk, 'write'),
      reason: inner.reason || `runs another command through \`${cmd}\``
    };
  }

  // A command given by path may be anything: `./ls`, `/tmp/evil/cat`. Only a bare name (looked up on the
  // PATH the person has) or the system's own directories count as the command they say.
  if (raw.includes('/') && !SYSTEM_BIN.test(raw)) {
    return {
      risk: 'write',
      reason: `\`${raw}\` is run from a path, so it may not be the command its name says`
    };
  }
  if (assigned) {
    return {
      risk: 'write',
      reason: 'sets an environment variable for the command, which can change what runs'
    };
  }

  const classify = kindShellClassifier(cmd);
  if (!READ_COMMANDS.has(cmd) && !classify) {
    return { risk: 'write', reason: `\`${cmd}\` is not a command known to be read-only` };
  }

  // Known looking commands, with the flags/arguments that make them do more.
  const sensitive = args.find(isSensitiveArg);
  if (sensitive) {
    return { risk: 'write', reason: `reads a place that usually holds secrets (${sensitive})` };
  }
  const optionProblem = checkOptions(cmd, args);
  if (optionProblem) {
    const neverEnds = /never ends/.test(optionProblem) && (cmd === 'tail' || cmd === 'dmesg');
    return {
      risk: 'write',
      reason: cmd === 'tail' && neverEnds ? '`tail -f` never ends' : optionProblem
    };
  }
  switch (cmd) {
    case 'tail':
      break;
    case 'journalctl':
      if (has('--follow', '-f') || shortFlag('f'))
        return { risk: 'write', reason: '`journalctl -f` never ends' };
      break;
    case 'top':
      if (!(shortFlag('b') && shortFlag('n')))
        return { risk: 'write', reason: '`top` is interactive: use `top -b -n 1`' };
      break;
    case 'less':
    case 'more':
      return { risk: 'write', reason: 'interactive pager' };
    case 'watch':
      return { risk: 'write', reason: 'runs forever' };
    case 'find':
      if (args.some(a => /^-(exec|execdir|ok|okdir|delete)$/.test(a)))
        return {
          risk: 'destructive',
          reason: '`find` is told to run or delete something (-exec, -ok, -delete)'
        };
      if (args.some(a => /^-(fprint|fprintf|fprint0|fls)$/.test(a)))
        return { risk: 'write', reason: '`find` is told to write a file (-fprint, -fls)' };
      break;
    case 'jq':
      if (args.some(a => /(^|[^\w])env([^\w]|$)|\$ENV|\$__prog/.test(a) && !a.startsWith('-')))
        return {
          risk: 'write',
          reason: '`jq` is reading the environment, which often holds secrets'
        };
      if (has('--rawfile', '--slurpfile', '-f', '--from-file'))
        return { risk: 'write', reason: '`jq` reads a file it is told about' };
      break;
    case 'ip': {
      const verdict = assessIp(args);
      if (verdict) return verdict;
      break;
    }
    case 'systemctl': {
      const sub = operands[0] ?? '';
      // `systemctl -H status stop nginx`: the value of -H passes for the verb, the real verb comes later.
      const laterVerb = operands.slice(1).find(o => SYSTEMCTL_MUTATING.has(o));
      if (laterVerb) {
        return {
          risk: 'destructive',
          reason: `\`systemctl … ${laterVerb}\` changes a service`
        };
      }
      if (
        ![
          'status',
          'is-active',
          'is-enabled',
          'is-failed',
          'list-units',
          'list-unit-files',
          'list-timers',
          'list-sockets',
          'show',
          'cat'
        ].includes(sub)
      ) {
        const destructive = [
          'stop',
          'disable',
          'mask',
          'kill',
          'poweroff',
          'reboot',
          'halt',
          'isolate'
        ].includes(sub);
        return {
          risk: destructive ? 'destructive' : 'write',
          reason: `\`systemctl ${sub || ''}\` changes a service`.trim()
        };
      }
      break;
    }
    case 'timedatectl':
    case 'hostnamectl':
      if (operands.some(o => !['status', 'show'].includes(o)))
        return { risk: 'write', reason: `changes the system (${cmd} ${operands.join(' ')})` };
      break;
    case 'docker':
    case 'crictl': {
      // A global option may take a value (`docker -H ps run …`), which would pass for the subcommand.
      if (args[0]?.startsWith('-') && operands.length) {
        return { risk: 'write', reason: `\`${cmd}\` has an option before the subcommand` };
      }
      const sub = operands[0] ?? '';
      const readSubs = [
        'ps',
        'images',
        'logs',
        'inspect',
        'stats',
        'top',
        'version',
        'info',
        'port',
        'diff',
        'events',
        'history',
        'ls',
        'pods',
        'containers',
        'img'
      ];
      if (
        cmd === 'docker' &&
        ['container', 'image', 'volume', 'network', 'compose', 'system'].includes(sub)
      ) {
        const second = operands[1] ?? '';
        if (
          ['ls', 'list', 'ps', 'inspect', 'logs', 'top', 'stats', 'df', 'config', 'port'].includes(
            second
          )
        )
          break;
        const destructive = ['rm', 'rmi', 'prune', 'kill', 'down', 'stop'].includes(second);
        return {
          risk: destructive ? 'destructive' : 'write',
          reason: `\`docker ${sub} ${second}\` changes containers`
        };
      }
      if (!readSubs.includes(sub)) {
        const destructive = ['rm', 'rmi', 'kill', 'stop', 'prune'].includes(sub);
        return {
          risk: destructive ? 'destructive' : 'write',
          reason: `\`${cmd} ${sub}\` changes containers`
        };
      }
      if (sub === 'logs' && (has('-f', '--follow') || shortFlag('f')))
        return { risk: 'write', reason: 'follows logs forever' };
      if (sub === 'stats' && !has('--no-stream'))
        return { risk: 'write', reason: '`docker stats` streams: use --no-stream' };
      break;
    }
    default:
      if (classify) return classify(args);
      break;
  }
  return { risk: 'read', reason: '' };
}

/** Verbs of `systemctl` that change something, looked for after the first operand too. */
const SYSTEMCTL_MUTATING = new Set([
  'start',
  'stop',
  'restart',
  'reload',
  'try-restart',
  'reload-or-restart',
  'enable',
  'disable',
  'mask',
  'unmask',
  'kill',
  'poweroff',
  'reboot',
  'halt',
  'isolate',
  'edit',
  'daemon-reload',
  'set-property',
  'link'
]);

/**
 * The risk of a command line. `read` only when every part is a known read-only command with no
 * redirect, substitution or grouping; destructive when a destructive command appears anywhere.
 */
export function assessShellCommand(commandLine: string): ShellAssessment {
  const text = commandLine.trim();
  if (!text) return { risk: 'read', reason: '' };

  const parsed = parse(text);
  let risk = 'read' as ShellRisk;
  let reason = '';
  const raise = (r: ShellRisk, why: string) => {
    if (RANK[r] > RANK[risk] || (r === risk && !reason)) {
      risk = worst(risk, r);
      reason = why;
    }
  };

  if (parsed.unterminated) raise('write', 'an unclosed quote means the command cannot be checked');
  if (parsed.unsafeSyntax.length) {
    raise(
      'write',
      `uses ${parsed.unsafeSyntax.join(', ')}, so what it runs cannot be fully checked`
    );
  }
  for (const segment of parsed.segments) {
    const a = assessCommand(segment.words);
    if (RANK[a.risk] > RANK[risk]) raise(a.risk, a.reason);
  }
  // A kubectl line that names Secrets is never a read, however it is reached (a wrapper, a pipe).
  if (/\bkubectl\b/.test(text) && /secret/i.test(text)) {
    raise('write', 'a kubectl command that names Secrets could print their values');
  }

  // A destructive command hidden where the parser did not look (inside "$(…)", `sh -c '…'`, a quoted
  // script, a variable, a brace expansion): scan every word for one. Wide on purpose; a false alarm
  // asks, a miss does damage. A plain redirect does not hide anything: the words around it were seen.
  if (risk !== 'destructive') {
    const split = (w: string) => w.split(/[\s;&|()`$<>{},=:]+/);
    const everyWord = [
      ...parsed.segments.flatMap(s => s.words.flatMap(split)),
      ...parsed.quoted.flatMap(split)
    ];
    // Quoted text is data for most commands (`echo "do not rm"`) and code for an interpreter.
    const runsInterpreter = parsed.segments.some(seg => {
      const c = commandOf(seg.words);
      return (
        !!c &&
        (SHELLS.has(c.cmd) ||
          INTERPRETER.test(c.cmd) ||
          WRAPPERS.has(c.cmd) ||
          ['awk', 'ssh', 'expect'].includes(c.cmd)) // footprint-ignore: the OpenSSH client runs remote commands
      );
    });
    const oddCommandWord = parsed.segments.some(seg => /[,]/.test(commandOf(seg.words)?.raw ?? ''));
    const cannotSee =
      parsed.unsafeSyntax.some(kind => !STREAM_ONLY.has(kind)) ||
      parsed.unterminated ||
      runsInterpreter ||
      oddCommandWord;
    const hidden = everyWord.map(w => w.replace(/^.*\//, '')).find(isHiddenDestructive);
    const looksLikeCommandPosition = (w: string) => {
      const re = new RegExp(
        `(^|[\\s;&|(\`$<>{}'"=,:])(/\\S*/)?${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s;&|)\`'"$<>{},=:])`
      );
      return re.test(text);
    };
    if (hidden && cannotSee && (parsed.unterminated || looksLikeCommandPosition(hidden))) {
      raise('destructive', `contains \`${hidden}\` where it cannot be checked`);
    }
  }

  return { risk, reason: risk === 'read' ? '' : reason };
}
