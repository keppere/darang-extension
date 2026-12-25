import type { ScriptPhase } from './script.types';

// What a script can use besides JavaScript itself. The declarations are the documentation: an editor shows them, and
// a test holds them against what the interpreter really has.

interface ScriptGlobal {
  name: string;
  /** Absent for one that every script has. */
  phase?: ScriptPhase;
  declaration: string;
}

export const SCRIPT_GLOBALS: readonly ScriptGlobal[] = [
  {
    name: 'request',
    phase: 'before',
    declaration: `/** The request that is about to be sent. What you change here is changed for this send only. */
declare const request: {
  method: string;
  url: string;
  readonly headers: {
    /** The value of a header, whatever its case. Several of one name are joined with a comma. */
    get(name: string): string | undefined;
    getAll(name: string): string[];
    /** Replaces every header of that name. */
    set(name: string, value: string | number | boolean): void;
    remove(name: string): void;
  };
  /** The body as text. Reading one that is not text is an error. Set it to \`undefined\` to send none. */
  body: string | undefined;
};`
  },
  {
    name: 'request',
    phase: 'after',
    declaration: `/** The request that was sent. */
declare const request: {
  readonly method: string;
  readonly url: string;
  readonly headers: {
    /** The value of a header, whatever its case. Several of one name are joined with a comma. */
    get(name: string): string | undefined;
    getAll(name: string): string[];
  };
  /** The body as text. Reading one that is not text is an error. */
  readonly body: string | undefined;
};`
  },
  {
    name: 'response',
    phase: 'after',
    declaration: `/** The reply. */
declare const response: {
  readonly status: number;
  readonly statusText: string;
  /** How long it took, in milliseconds. */
  readonly time: number;
  readonly headers: {
    /** The value of a header, whatever its case. Several of one name are joined with a comma. */
    get(name: string): string | undefined;
    getAll(name: string): string[];
  };
  /** The body as text. An error when it is not text, or too long for a script. */
  text(): string;
  /** The body read as JSON. */
  json(): any;
};`
  },
  {
    name: 'check',
    phase: 'after',
    declaration: `/**
 * Records a check of the reply. It passes when the condition is truthy. Given a function, what that returns is the
 * condition, and an error it throws is the reason the check failed. Returns whether it passed.
 */
declare function check(name: string, condition: () => Promise<unknown>): Promise<boolean>;
declare function check(name: string, condition: Promise<unknown>): Promise<boolean>;
declare function check(name: string, condition: unknown): boolean;`
  },
  {
    name: 'variables',
    declaration: `/** The variables a request can use as \`{{name}}\`. Secrets are known by name only: reading or changing one is an error. */
declare const variables: {
  get(name: string): string | undefined;
  /** Also \`true\` for a secret. */
  has(name: string): boolean;
  /** Values are text. For an object, use \`JSON.stringify\`. */
  set(name: string, value: string | number | boolean): void;
  remove(name: string): void;
};`
  },
  {
    name: 'run',
    declaration: `/** Where this is in a run of a folder or collection. */
declare const run: {
  /** From 1. \`undefined\` outside a run. */
  readonly iteration: number | undefined;
  /** The values of this iteration's row, by column. Empty without a data file. */
  readonly row: Readonly<Record<string, string | undefined>>;
};`
  },
  {
    name: 'console',
    declaration: `/** Writes to the log of the script. Objects are written as JSON. */
declare const console: {
  log(...values: unknown[]): void;
  info(...values: unknown[]): void;
  warn(...values: unknown[]): void;
  error(...values: unknown[]): void;
};`
  },
  {
    name: 'hash',
    declaration: `/** The hash of a text (as UTF-8) or of bytes. */
declare function hash(
  algorithm: 'SHA-256' | 'SHA-512' | 'SHA-1' | 'MD5',
  data: string | ArrayBuffer | ArrayBufferView,
  encoding?: 'hex' | 'base64' | 'base64url'
): string;`
  },
  {
    name: 'hmac',
    declaration: `/** The HMAC of a text (as UTF-8) or of bytes, with a key that is either. */
declare function hmac(
  algorithm: 'SHA-256' | 'SHA-512' | 'SHA-1' | 'MD5',
  key: string | ArrayBuffer | ArrayBufferView,
  data: string | ArrayBuffer | ArrayBufferView,
  encoding?: 'hex' | 'base64' | 'base64url'
): string;`
  },
  {
    name: 'crypto',
    declaration: `declare const crypto: {
  randomUUID(): string;
  /** Fills an array of integers with random values, 65,536 bytes at most, and returns it. */
  getRandomValues<T extends ArrayBufferView>(array: T): T;
};`
  },
  {
    name: 'btoa',
    declaration: `/** Base64 of a text whose characters each fit in one byte. */
declare function btoa(text: string): string;`
  },
  {
    name: 'atob',
    declaration: `declare function atob(base64: string): string;`
  },
  {
    name: 'TextEncoder',
    declaration: `declare class TextEncoder {
  readonly encoding: 'utf-8';
  encode(text?: string): Uint8Array;
}`
  },
  {
    name: 'TextDecoder',
    declaration: `/** Reads UTF-8, and no other encoding. */
declare class TextDecoder {
  constructor(encoding?: 'utf-8' | 'utf8', options?: { fatal?: boolean; ignoreBOM?: boolean });
  readonly encoding: 'utf-8';
  decode(bytes?: ArrayBuffer | ArrayBufferView): string;
}`
  }
];

export const scriptGlobalsOf = (phase: ScriptPhase): readonly ScriptGlobal[] =>
  SCRIPT_GLOBALS.filter(entry => entry.phase === undefined || entry.phase === phase);

/** TypeScript declarations of what a script of this phase can use, for an editor. */
export const scriptDeclarations = (phase: ScriptPhase): string =>
  scriptGlobalsOf(phase)
    .map(({ declaration }) => declaration)
    .join('\n\n');
