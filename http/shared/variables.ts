import type { HttpVariable } from './collection.types';
import type { HttpEnvironment } from './environment';
import { encodeMarked, joinMarked, plainText, secretText, type MarkedText } from './markedText';

/** How many variables deep a value may go: a template's own variable is the first. */
export const MAX_VARIABLE_DEPTH = 5;
/** Limits on one template, since a few nested variables can multiply into gigabytes. */
export const MAX_FILLED_LENGTH = 20_000_000;
export const MAX_VARIABLE_USES = 100_000;

export type FillProblem = (
  | { kind: 'unknown-variable'; name: string }
  | { kind: 'variable-loop'; names: string[] }
  | { kind: 'variable-too-deep'; names: string[] }
  | { kind: 'too-large' }
  | { kind: 'invalid-header-name' }
  | { kind: 'reserved-header'; name: string }
  | { kind: 'invalid-header-value' }
  | { kind: 'invalid-url' }
  | { kind: 'invalid-method' }
  /** Of a WebSocket. */
  | { kind: 'invalid-protocol' }
  /** A file nobody picked for this request on this device. The path is empty when none was chosen at all. */
  | { kind: 'file-not-picked'; path: string }
  /** A body this version cannot send. */
  | { kind: 'unsupported-body' }
  | { kind: 'unsupported-scheme' }
  | { kind: 'credentials-in-url' }
  | { kind: 'invalid-host-value'; names: string[] }
  | { kind: 'secret-in-host'; names: readonly string[] }
  | { kind: 'secret-in-name'; names: readonly string[] }
  | { kind: 'dot-segment' }
  /** A sign-in this version does not know. */
  | { kind: 'unsupported-sign-in' }
  | { kind: 'sign-in-incomplete'; missing: SignInField }
  /** Its token is kept with an environment. */
  | { kind: 'sign-in-needs-environment' }
  /** Nobody signed in yet, or the sign-in has ended. */
  | { kind: 'not-signed-in' }
  | { kind: 'unsafe-sign-in-address' }
  /** The sign-in address has a parameter that Darang sets. */
  | { kind: 'sign-in-field-in-address'; name: string }
  | { kind: 'invalid-redirect-address' }
  /** A value of the request itself that is a credential, and no reference to a secret. */
  | { kind: 'literal-credential'; name: string }
  /** One under the name of a secret, which it would replace with nothing. */
  | { kind: 'empty-credential'; name: string }
) & {
  /** The header, parameter or form field it is in. */
  fieldId?: string;
};

export type SignInField =
  | 'key-name'
  | 'key-value'
  | 'token'
  | 'sign-in-address'
  | 'token-address'
  | 'client-id'
  | 'user-name'
  | 'signing-key'
  | 'access-key-id'
  | 'secret-access-key'
  | 'region'
  | 'service'
  | 'consumer-key';

/** A template that was filled in, or everything that stops it from being sent. */
export type Filled<T> = { ok: true; value: T } | { ok: false; problems: FillProblem[] };

export interface BuiltInSource {
  uuid(): string;
  now(): Date;
  /** A whole number from 0 to 1000. */
  randomInt(): number;
}

const SYSTEM_BUILT_INS: BuiltInSource = {
  uuid: () => crypto.randomUUID(),
  now: () => new Date(),
  randomInt: () => Math.floor(Math.random() * 1001)
};

export interface VariableSources {
  /**
   * The run's own values, such as a row's columns. A name with no value there has none at all: what the environment has
   * under it is not what the row meant.
   */
  run?: ReadonlyMap<string, string | undefined>;
  /** What scripts of this send set. They are treated like captured values. */
  scripted?: ReadonlyMap<string, string>;
  /** The values of the request itself, `baseUrl` included. */
  values?: readonly HttpVariable[];
  /** Values captured from earlier replies. One may be a token, so what is made from them is marked like a secret. */
  captured?: ReadonlyMap<string, string>;
  /** A name that a run was to capture again and did not. Nothing below the request's own values stands in for it. */
  isOutdated?: (name: string) => boolean;
  environment?: Pick<HttpEnvironment, 'baseUrl' | 'variables' | 'secrets'>;
  collection?: { variables: readonly HttpVariable[] };
  builtIns?: BuiltInSource;
}

export interface ScopedVariable {
  value: string;
  /** `text` is used as it is, and a `captured` value too; only a `template` may use other variables. */
  kind: 'secret' | 'captured' | 'text' | 'template';
}

export type VariableScope = (name: string) => ScopedVariable | undefined;

/** The names that `builtInValue` knows. */
export const BUILT_IN_NAMES = ['$uuid', '$timestamp', '$isoTimestamp', '$randomInt'] as const;

function builtInValue(name: string, builtIns: BuiltInSource): string | undefined {
  switch (name) {
    case '$uuid':
      return builtIns.uuid();
    case '$timestamp':
      return String(Math.floor(builtIns.now().getTime() / 1000));
    case '$isoTimestamp':
      return builtIns.now().toISOString();
    case '$randomInt':
      return String(builtIns.randomInt());
    default:
      return undefined;
  }
}

/** The first enabled variable of each name. */
function byName(variables: readonly HttpVariable[]): Map<string, string> {
  const values = new Map<string, string>();
  for (const { name, value, enabled } of variables) {
    const key = name.trim();
    if (enabled !== false && !values.has(key)) values.set(key, value);
  }
  return values;
}

/** `{{baseUrl}}/users` should not become `//users`. */
const withoutEndSlash = (baseUrl: string): string => baseUrl.trim().replace(/\/$/, '');

const ownBaseUrl = (environment: Pick<HttpEnvironment, 'baseUrl'> | undefined) =>
  withoutEndSlash(environment?.baseUrl ?? '') || undefined;

/** The names the base URL of a request is made of, those inside its variables too: a reply that supplied one would choose the server. */
export function baseUrlNames({
  environment,
  collection,
  values
}: {
  values?: VariableSources['values'];
  environment?: Pick<HttpEnvironment, 'baseUrl' | 'variables'>;
  collection?: VariableSources['collection'];
}): Set<string> {
  const environmentVariables = byName(environment?.variables ?? []);
  const collectionVariables = byName(collection?.variables ?? []);
  const own = byName(values ?? []);
  const names = new Set(['baseUrl']);
  const pending = [
    own.get('baseUrl') ?? ownBaseUrl(environment) ?? collectionVariables.get('baseUrl') ?? ''
  ];
  for (let template = pending.pop(); template !== undefined; template = pending.pop()) {
    for (const part of parseTemplate(template)) {
      if (part.kind !== 'variable' || names.has(part.name)) continue;
      names.add(part.name);
      pending.push(
        own.get(part.name) ??
          environmentVariables.get(part.name) ??
          collectionVariables.get(part.name) ??
          ''
      );
    }
  }
  return names;
}

/**
 * Where a name gets its value: the run's own values, what a script of this send set, the request's own values, values
 * captured from replies, the environment, then the collection.
 * Two exceptions keep secrets safe. A secret's name always means the secret, whatever a row or a reply calls its values;
 * only the request's own value replaces it, and `valueProblems` sees to it that this one is a reference.
 * And a run's value, a captured one or a secret is never searched for variables: a reply that says `{{apiToken}}` must not receive the token, and a password
 * that holds braces must not turn up in an error.
 *
 * A name that a run was to capture again and did not has no value from there on: not the old one, nor the environment's or the collection's.
 *
 * A name that starts with `$` is a built-in value and nothing else. `baseUrl` is the request's own value or the
 * environment's setting. Without one, the collection may supply it, as imported collections do, but never a run or a reply, which must not choose the
 * server. A reply supplies none of the variables the base URL is made of either.
 */
export function createVariableScope(sources: VariableSources): VariableScope {
  const { run, scripted, values, captured, isOutdated, environment, collection } = sources;
  const { builtIns = SYSTEM_BUILT_INS } = sources;
  const own = byName(values ?? []);
  const secrets = byName(environment?.secrets ?? []);
  const environmentVariables = byName(environment?.variables ?? []);
  const collectionVariables = byName(collection?.variables ?? []);
  const baseUrl = ownBaseUrl(environment);

  const reserved =
    captured?.size || scripted?.size || isOutdated
      ? baseUrlNames({ environment, collection, values })
      : undefined;

  return name => {
    if (name.startsWith('$')) {
      const value = builtInValue(name, builtIns);
      return value === undefined ? undefined : { value, kind: 'text' };
    }
    const isBaseUrl = name === 'baseUrl';
    const written = own.get(name);
    const ofRequest: ScopedVariable | undefined =
      written === undefined
        ? undefined
        : { value: isBaseUrl ? withoutEndSlash(written) : written, kind: 'template' };
    const secret = secrets.get(name);
    if (secret !== undefined) return ofRequest ?? { value: secret, kind: 'secret' };
    if (!isBaseUrl && run?.has(name)) {
      const ofRow = run.get(name);
      return ofRow === undefined ? undefined : { value: ofRow, kind: 'text' };
    }
    const fromScript = reserved?.has(name) ? undefined : scripted?.get(name);
    if (fromScript !== undefined) return { value: fromScript, kind: 'captured' };
    if (ofRequest) return ofRequest;
    if (!reserved?.has(name) && isOutdated?.(name)) return undefined;
    const fromReply = reserved?.has(name) ? undefined : captured?.get(name);
    if (fromReply !== undefined) return { value: fromReply, kind: 'captured' };
    const fromEnvironment = isBaseUrl ? baseUrl : environmentVariables.get(name);
    const value = fromEnvironment ?? collectionVariables.get(name);
    return value === undefined ? undefined : { value, kind: 'template' };
  };
}

export type TemplatePart = { kind: 'text'; text: string } | { kind: 'variable'; name: string };

/** `{{name}}`. The length limit keeps a long run of braces from being searched again at every one of them. */
export const VARIABLE_REFERENCE = /\{\{([^{}\r\n]{1,200})\}\}/g;

/** Cuts a template at its `{{name}}` references. Braces that hold no name are text. */
export function parseTemplate(template: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let position = 0;
  for (const match of template.matchAll(VARIABLE_REFERENCE)) {
    const name = match[1].trim();
    if (name === '') continue;
    if (match.index > position) {
      parts.push({ kind: 'text', text: template.slice(position, match.index) });
    }
    parts.push({ kind: 'variable', name });
    position = match.index + match[0].length;
  }
  if (position < template.length) parts.push({ kind: 'text', text: template.slice(position) });
  return parts;
}

/** Gives references another name, all at once: two names can swap. References `names` does not hold stay as they are. */
export function renameReferences(template: string, names: ReadonlyMap<string, string>): string {
  if (!template.includes('{{')) return template;
  return template.replace(VARIABLE_REFERENCE, (reference, name: string) => {
    const next = names.get(name.trim());
    return next === undefined ? reference : `{{${next}}}`;
  });
}

/** Whether a template says something itself, rather than only through variables. */
export function hasLiteralText(template: string): boolean {
  return parseTemplate(template).some(part => part.kind === 'text' && part.text.trim() !== '');
}

/** Text from one place: the template itself, or the value of one variable without what other variables put in it. */
export interface FilledPiece {
  /** The variables it came through, outermost first. Empty for the template's own text. */
  path: readonly string[];
  content: MarkedText;
}

/** What a stretch of the template's own text, or one of its variables, stands for. */
export type FilledPart = readonly FilledPiece[];

class Expansion {
  readonly problems: FillProblem[] = [];
  private readonly reported = new Set<string>();
  private length = 0;
  private uses = 0;

  constructor(private readonly scope: VariableScope) {}

  parts(template: string): FilledPart[] {
    const parts: FilledPart[] = [];
    for (const part of parseTemplate(template)) {
      if (this.isTooLarge()) break;
      const pieces: FilledPiece[] = [];
      this.expand(part, [], pieces);
      parts.push(pieces);
    }
    return parts;
  }

  private expand(part: TemplatePart, path: readonly string[], pieces: FilledPiece[]): void {
    if (part.kind === 'text') this.add({ path, content: plainText(part.text) }, pieces);
    else this.expandVariable(part.name, path, pieces);
  }

  private expandVariable(name: string, outer: readonly string[], pieces: FilledPiece[]): void {
    this.uses++;
    const path = [...outer, name];
    if (outer.includes(name)) {
      this.report({ kind: 'variable-loop', names: path.slice(outer.indexOf(name)) });
      return;
    }
    if (path.length > MAX_VARIABLE_DEPTH) {
      this.report({ kind: 'variable-too-deep', names: path });
      return;
    }
    const found = this.scope(name);
    if (!found) {
      this.report({ kind: 'unknown-variable', name });
      return;
    }
    switch (found.kind) {
      case 'secret':
      case 'captured':
        this.add({ path, content: secretText(found.value, name) }, pieces);
        break;
      case 'text':
        this.add({ path, content: plainText(found.value) }, pieces);
        break;
      case 'template':
        for (const part of parseTemplate(found.value)) {
          if (this.isTooLarge()) break;
          this.expand(part, path, pieces);
        }
        break;
      default:
        found.kind satisfies never;
    }
  }

  private add(piece: FilledPiece, pieces: FilledPiece[]): void {
    this.length += piece.content.text.length;
    pieces.push(piece);
  }

  /** Reports it too. */
  isTooLarge(): boolean {
    if (this.length <= MAX_FILLED_LENGTH && this.uses <= MAX_VARIABLE_USES) return false;
    this.report({ kind: 'too-large' });
    return true;
  }

  private report(problem: FillProblem): void {
    const key = JSON.stringify(problem);
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.problems.push(problem);
  }
}

/** Fills in a template and keeps its pieces apart, for a place that treats a variable's value differently. */
export function fillParts(template: string, scope: VariableScope): Filled<FilledPart[]> {
  const expansion = new Expansion(scope);
  const value = expansion.parts(template);
  // A last value can pass the limit with nothing after it to notice.
  if (expansion.problems.length === 0) expansion.isTooLarge();
  return expansion.problems.length === 0
    ? { ok: true, value }
    : { ok: false, problems: expansion.problems };
}

/** Whether the text after `json` is inside a string of it, when the text before `json` was, or was not. */
function isInStringAfter(json: string, wasInString: boolean): boolean {
  let isInString = wasInString;
  for (let index = 0; index < json.length; index++) {
    if (json[index] === '"') isInString = !isInString;
    else if (json[index] === '\\' && isInString) index++;
  }
  return isInString;
}

const inJsonString = (text: string): string => JSON.stringify(text).slice(1, -1);

/**
 * Fills in a JSON body. A value inside quotes is written as JSON writes it, so that a quote or a line break in it does not
 * end the string. A value outside quotes goes in as it is: it can be a number, or JSON of its own.
 */
export function fillJson(template: string, scope: VariableScope): Filled<MarkedText> {
  const parts = fillParts(template, scope);
  if (!parts.ok) return parts;
  let isInString = false;
  // How deep the text is that opened the string: a value can be JSON with strings and variables of its own.
  let openedAt = 0;
  const pieces = parts.value.flat().map(({ path, content }) => {
    if (isInString && path.length > openedAt) return encodeMarked(content, inJsonString);
    isInString = isInStringAfter(content.text, isInString);
    openedAt = path.length;
    return content;
  });
  return { ok: true, value: joinMarked(pieces) };
}

/** Fills in a template whose values go in as they are: a text body, a user name, a token. */
export function fillText(template: string, scope: VariableScope): Filled<MarkedText> {
  const parts = fillParts(template, scope);
  return parts.ok
    ? { ok: true, value: joinMarked(parts.value.flat().map(piece => piece.content)) }
    : parts;
}
