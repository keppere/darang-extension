// ──────────────────────────────────────────────
// Reading a `kubectl` argument list the way kubectl does.
//
// One place for the facts about kubectl's own flags, so the code that RUNS kubectl
// (`main/kubectl.ts`) and the code that CLASSIFIES a command line (`kubectlPolicy.ts`) find the same
// verb. They used to guess separately: `--warnings-as-errors delete …` was a flag with a value to one
// and the verb `delete` to the other.
// ──────────────────────────────────────────────

/** Global flags that take a value as the next argument, so it is not mistaken for the verb. */
export const VALUE_FLAGS = new Set([
  'n',
  'namespace',
  'request-timeout',
  'v',
  'profile',
  'profile-output',
  'log-flush-frequency'
]);

/** Short flags that take no value, so a flag written right after them in one word (`-As<url>`) is still read as a flag. */
export const BOOLEAN_SHORT_FLAGS = new Set(['A', 'h', 'i', 'q', 'R', 't', 'w', 'W', 'y']);

/** Global flags known to take no value. Any other flag before the verb may or may not take one. */
const KNOWN_BOOLEAN_FLAGS = new Set([
  'all-namespaces',
  'warnings-as-errors',
  'match-server-version',
  'disable-compression',
  'help',
  'insecure-skip-tls-verify'
]);

/**
 * A flag's name as kubectl reads it: `--insecure_skip_tls_verify` is `--insecure-skip-tls-verify` (kubectl normalises
 * underscores to dashes), and `--server=x` is `server`.
 */
export const flagName = (arg: string): string =>
  arg.replace(/^-+/, '').split('=')[0].replace(/_/g, '-');

/** The first argument that is not a flag or a flag's value, so `-n status restart` is `restart`. */
export function firstPositional(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') return undefined;
    if (arg.startsWith('-')) {
      if (VALUE_FLAGS.has(flagName(arg)) && !arg.includes('=')) i++;
      continue;
    }
    return arg;
  }
  return undefined;
}

/**
 * Every verb the argument list could mean. Usually one. A flag before the verb that is neither known to
 * take a value nor known not to (a flag this list does not know) is read both ways, and the caller
 * judges the worst of them: the classifier must not guess.
 */
export function verbCandidates(args: string[]): { verb: string; rest: string[] }[] {
  const found: { verb: string; rest: string[] }[] = [];
  const walk = (start: number, depth: number) => {
    for (let i = start; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--') return;
      if (arg.startsWith('-')) {
        const name = flagName(arg);
        if (arg.includes('=')) continue;
        if (VALUE_FLAGS.has(name)) {
          i++;
          continue;
        }
        const glued = !arg.startsWith('--') && arg.length > 2;
        if (glued || KNOWN_BOOLEAN_FLAGS.has(name) || BOOLEAN_SHORT_FLAGS.has(name)) continue;
        // Unknown: it may take the next word as its value. Try that reading too (bounded).
        if (depth < 3) walk(i + 2, depth + 1);
        continue;
      }
      found.push({ verb: arg, rest: args.slice(i + 1) });
      return;
    }
  };
  walk(0, 0);
  return found;
}

const VALUE_OUTPUT_FORMATS = new Set([
  'yaml',
  'json',
  'jsonpath',
  'jsonpath-as-json',
  'jsonpath-file',
  'go-template',
  'go-template-file',
  'template',
  'templatefile',
  'custom-columns',
  'custom-columns-file'
]);

/**
 * The output formats that print the object itself (or let the caller pick fields out of it) and so
 * would carry values the assistant must not see unmasked: `-o yaml`, `-ojson`, `--output=jsonpath=…`,
 * `-o go-template=…`, `-o custom-columns=…`, `--template`. Undefined when the line asks for none.
 */
export function objectPrintingFormat(args: string[]): string | undefined {
  const formatOf = (value: string | undefined): string | undefined => {
    const name = (value ?? '').split('=')[0].toLowerCase();
    return VALUE_OUTPUT_FORMATS.has(name) ? name : undefined;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') return undefined;
    if (!arg.startsWith('-') || arg === '-') continue;
    if (arg.startsWith('--')) {
      const name = flagName(arg);
      if (name === 'template') return 'template';
      if (name === 'output') {
        const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[i + 1];
        const format = formatOf(value);
        if (format) return format;
      }
      continue;
    }
    // A cluster of short flags: `-o yaml`, `-oyaml`, `-o=yaml`, `-Ao yaml`.
    for (let k = 1; k < arg.length; k++) {
      const char = arg[k];
      if (char === 'o') {
        let value = arg.slice(k + 1);
        if (value.startsWith('=')) value = value.slice(1);
        const format = formatOf(value || args[i + 1]);
        if (format) return format;
        break;
      }
      if (!BOOLEAN_SHORT_FLAGS.has(char)) break;
    }
  }
  return undefined;
}

/** Whether any argument, anywhere (a flag's value, after `=`, a resource list), names Secrets. */
export function mentionsSecrets(args: string[]): boolean {
  return args.some(arg => /secret/i.test(arg));
}

/** Whether `--raw` (a request straight to the API server path) is on the line. */
export function usesRaw(args: string[]): boolean {
  for (const arg of args) {
    if (arg === '--') return false;
    if (arg.startsWith('--') && flagName(arg) === 'raw') return true;
  }
  return false;
}

/** Short flags of `kubectl logs` that take a value: the rest of their word is it (`-cfront`), not more flags. */
const LOGS_VALUE_SHORT_FLAGS = new Set(['c', 'l', 'n', 's', 'v']);

/** Whether a `kubectl logs` line follows the log: `-f`, `-pf`, `--follow`, `--follow=<anything but false>`. */
export function followsLogs(args: string[]): boolean {
  return args.some(arg => {
    if (arg.startsWith('--')) {
      return flagName(arg) === 'follow' && arg !== '--follow=false';
    }
    if (!arg.startsWith('-')) return false;
    for (const letter of arg.slice(1)) {
      if (letter === 'f') return true;
      if (letter === '=' || LOGS_VALUE_SHORT_FLAGS.has(letter)) return false;
    }
    return false;
  });
}
