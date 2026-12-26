import { createHash, createHmac, getRandomValues, randomUUID } from 'node:crypto';
import {
  SCRIPT_LOG_LEVELS,
  type ScriptBody,
  type ScriptCheck,
  type ScriptHeader,
  type ScriptHeaderChange,
  type ScriptInput,
  type ScriptLog,
  type ScriptRequestChanges,
  type ScriptVariableChange
} from '@ext/http/shared/scripts/script.types';
import { SCRIPT_LIMITS } from '@ext/http/shared/scripts/scriptLimits';
import {
  bodyProblem,
  changeHeader,
  headerNameProblem,
  headerValueProblem,
  isSameHeader,
  methodProblem,
  urlProblem,
  variableNameProblem,
  variableValueProblem
} from '@ext/http/shared/scripts/scriptRules';
import { withHelp } from './missingGlobals';

/** What a script can pass: texts and bytes. Anything else arrives as `undefined`. */
export type HostArgument = string | Uint8Array | undefined;
export type HostAnswer = string | string[] | number | boolean | Uint8Array | undefined | void;
export type HostCall = (...args: HostArgument[]) => HostAnswer;

export interface HostCalls {
  calls: ReadonlyMap<string, HostCall>;
  /** Why the script failed, in its own words. */
  explained(): { text: string; stack: string } | undefined;
  /** Something about the script that its author should know. */
  warn(text: string): void;
  record(): { checks: ScriptCheck[]; logs: ScriptLog[] };
  changes(): { variables: ScriptVariableChange[]; request: ScriptRequestChanges };
}

const DIGESTS = new Map([
  ['SHA-256', 'sha256'],
  ['SHA-512', 'sha512'],
  ['SHA-1', 'sha1'],
  ['MD5', 'md5']
]);

const cut = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

/** A script can call with anything, also around its API. */
function textIn(argument: HostArgument): string {
  if (typeof argument !== 'string') throw new TypeError('A text is missing.');
  return argument;
}

const bytesIn = (argument: HostArgument): Uint8Array =>
  argument instanceof Uint8Array ? argument : Buffer.from(textIn(argument), 'utf8');

function refuse(problem: string | undefined): void {
  if (problem !== undefined) throw new Error(problem);
}

function digestIn(argument: HostArgument): string {
  const digest = DIGESTS.get(textIn(argument).toUpperCase());
  if (!digest) throw new Error(`Use one of these algorithms: ${[...DIGESTS.keys()].join(', ')}.`);
  return digest;
}

function encodingIn(argument: HostArgument): 'hex' | 'base64' | 'base64url' {
  if (argument === 'hex' || argument === 'base64' || argument === 'base64url') return argument;
  throw new Error('The encoding is hex, base64 or base64url.');
}

function bodyText(body: ScriptBody): string {
  if ('problem' in body) throw new Error(body.problem);
  return body.text;
}

const valuesOf = (headers: readonly ScriptHeader[], name: string): string[] =>
  headers.filter(header => isSameHeader(header.name, name)).map(header => header.value);

/** The part of the API that needs no state. */
const HELPERS: [string, HostCall][] = [
  ['uuid', () => randomUUID()],
  [
    'random-bytes',
    count => {
      const length = Number(textIn(count));
      if (!Number.isInteger(length) || length < 1 || length > SCRIPT_LIMITS.randomBytes) {
        throw new Error(
          `Ask for at most ${SCRIPT_LIMITS.randomBytes.toLocaleString('en')} random bytes at a time.`
        );
      }
      return getRandomValues(new Uint8Array(length));
    }
  ],
  [
    'hash',
    (algorithm, data, encoding) =>
      createHash(digestIn(algorithm)).update(bytesIn(data)).digest(encodingIn(encoding))
  ],
  [
    'hmac',
    (algorithm, key, data, encoding) =>
      createHmac(digestIn(algorithm), bytesIn(key))
        .update(bytesIn(data))
        .digest(encodingIn(encoding))
  ],
  ['btoa', text => btoa(textIn(text))],
  ['atob', text => atob(textIn(text))],
  ['encode', text => Buffer.from(textIn(text), 'utf8')],
  [
    'decode',
    (bytes, flags) => {
      const wanted = textIn(flags);
      return new TextDecoder('utf-8', {
        fatal: wanted.includes('fatal'),
        ignoreBOM: wanted.includes('keep-bom')
      }).decode(bytesIn(bytes));
    }
  ]
];

function requestCalls({ phase, request }: ScriptInput): {
  calls: [string, HostCall][];
  headers(): readonly ScriptHeader[];
  changes(): ScriptRequestChanges;
} {
  const now = { ...request };
  const changed: Pick<ScriptRequestChanges, 'method' | 'url' | 'body'> = {};
  const headerChanges = new Map<string, ScriptHeaderChange>();
  const applyHeader = (change: ScriptHeaderChange) => {
    refuse(headerNameProblem(change.name));
    const key = change.name.toLowerCase();
    if (!headerChanges.has(key) && headerChanges.size >= SCRIPT_LIMITS.headerChanges) {
      throw new Error(`A script changes at most ${SCRIPT_LIMITS.headerChanges} headers.`);
    }
    headerChanges.set(key, change);
    now.headers = changeHeader(now.headers, change);
  };

  const reading: [string, HostCall][] = [
    ['method', () => now.method],
    ['url', () => now.url],
    ['request-body', () => now.body && bodyText(now.body)]
  ];
  const writing: [string, HostCall][] = [
    [
      'set-method',
      value => {
        const method = textIn(value);
        refuse(methodProblem(method));
        now.method = changed.method = method;
      }
    ],
    [
      'set-url',
      value => {
        const url = textIn(value);
        refuse(urlProblem(url));
        now.url = changed.url = url;
      }
    ],
    [
      'set-header',
      (name, value) => {
        const text = textIn(value);
        refuse(headerValueProblem(text));
        applyHeader({ kind: 'set', name: textIn(name), value: text });
      }
    ],
    ['remove-header', name => applyHeader({ kind: 'remove', name: textIn(name) })],
    [
      'set-body',
      value => {
        const text = textIn(value);
        refuse(bodyProblem(text));
        now.body = { text };
        changed.body = { kind: 'text', text };
      }
    ],
    [
      'remove-body',
      () => {
        now.body = undefined;
        changed.body = { kind: 'none' };
      }
    ]
  ];
  return {
    calls: phase === 'before' ? [...reading, ...writing] : reading,
    headers: () => now.headers,
    changes: () => ({ ...changed, headers: [...headerChanges.values()] })
  };
}

function variableCalls({ variables, secretNames }: ScriptInput): {
  calls: [string, HostCall][];
  changes(): ScriptVariableChange[];
} {
  const values = new Map(variables.map(({ name, value }) => [name, value]));
  const secrets = new Set(secretNames);
  const changes = new Map<string, ScriptVariableChange>();
  const refuseSecret = (name: string, why: string) => {
    if (secrets.has(name)) throw new Error(`${name} is a secret. ${why}`);
  };
  const apply = (change: ScriptVariableChange) => {
    refuseSecret(change.name, 'A script cannot change it.');
    refuse(variableNameProblem(change.name));
    if (!changes.has(change.name) && changes.size >= SCRIPT_LIMITS.variableChanges) {
      throw new Error(`A script changes at most ${SCRIPT_LIMITS.variableChanges} variables.`);
    }
    changes.set(change.name, change);
    if (change.kind === 'set') values.set(change.name, change.value);
    else values.delete(change.name);
  };
  return {
    calls: [
      [
        'variable',
        argument => {
          const name = textIn(argument);
          refuseSecret(name, 'Scripts cannot read secrets: use {{name}} in the request instead.');
          return values.get(name);
        }
      ],
      ['has-variable', name => values.has(textIn(name)) || secrets.has(textIn(name))],
      [
        'set-variable',
        (name, argument) => {
          const value = textIn(argument);
          refuse(variableValueProblem(value));
          apply({ kind: 'set', name: textIn(name), value });
        }
      ],
      ['remove-variable', name => apply({ kind: 'remove', name: textIn(name) })]
    ],
    changes: () => [...changes.values()]
  };
}

function replyCalls(body: ScriptBody, checks: ScriptCheck[]): [string, HostCall][] {
  const open = new Set<ScriptCheck>();
  return [
    ['reply-body', () => bodyText(body)],
    [
      'open-check',
      name => {
        if (checks.length >= SCRIPT_LIMITS.checks) {
          throw new Error(`A script makes at most ${SCRIPT_LIMITS.checks} checks.`);
        }
        // Stands when nothing closes it: a check whose promise never settles did not pass.
        const check = {
          name: cut(textIn(name), SCRIPT_LIMITS.checkName),
          passed: false,
          message: 'The check did not finish.'
        };
        open.add(check);
        return checks.push(check) - 1;
      }
    ],
    [
      'close-check',
      (id, result, message) => {
        const check = checks[Number(textIn(id))];
        if (!check || !open.delete(check)) throw new Error('This check is closed.');
        check.passed = result === 'passed';
        check.message = check.passed
          ? ''
          : cut(withHelp(textIn(message)), SCRIPT_LIMITS.checkMessage);
      }
    ]
  ];
}

function createLog() {
  const logs: ScriptLog[] = [];
  let left: number = SCRIPT_LIMITS.allLogText;
  let isFull = false;
  return {
    logs,
    add({ level, text }: ScriptLog) {
      if (isFull) return;
      // The last place is for saying that there was more.
      isFull = logs.length >= SCRIPT_LIMITS.logs - 1 || left <= 0;
      if (isFull) {
        logs.push({ level: 'warn', text: 'The script logged more than is kept.' });
        return;
      }
      const kept = cut(text, Math.min(SCRIPT_LIMITS.logText, left));
      left -= kept.length;
      logs.push({ level, text: kept });
    }
  };
}

/**
 * Everything a script can do outside its interpreter. Each call checks what it is given, because a script can reach
 * them with any texts and bytes, and refuses with an error the script can catch.
 */
export function createHostCalls(input: ScriptInput): HostCalls {
  const request = requestCalls(input);
  const variables = variableCalls(input);
  const checks: ScriptCheck[] = [];
  const log = createLog();
  const reply = input.phase === 'after' ? input.reply : undefined;
  const headersNamed = (of: HostArgument, name: HostArgument) =>
    valuesOf(of === 'reply' && reply ? reply.headers : request.headers(), textIn(name));
  let explained: { text: string; stack: string } | undefined;
  return {
    calls: new Map<string, HostCall>([
      ...HELPERS,
      ...request.calls,
      ...variables.calls,
      ...(reply ? replyCalls(reply.body, checks) : []),
      ['all-headers', headersNamed],
      [
        'header',
        (of, name) => {
          const values = headersNamed(of, name);
          return values.length > 0 ? values.join(', ') : undefined;
        }
      ],
      [
        'log',
        (wanted, text) => {
          const level = SCRIPT_LOG_LEVELS.find(known => known === wanted) ?? 'log';
          log.add({ level, text: textIn(text) });
        }
      ],
      [
        'explain',
        (text, stack) => {
          explained = { text: textIn(text), stack: textIn(stack) };
        }
      ]
    ]),
    explained: () => explained,
    warn: text => log.add({ level: 'warn', text }),
    record: () => ({ checks, logs: log.logs }),
    changes: () => ({ variables: variables.changes(), request: request.changes() })
  };
}
