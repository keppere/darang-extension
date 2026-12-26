import type { HttpBody, HttpField, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { fillForm } from '@ext/http/shared/fillForm';
import { fillUrl } from '@ext/http/shared/fillUrl';
import { segmentsOf, type MarkedText } from '@ext/http/shared/markedText';
import type { SecretFinder } from '@ext/http/shared/secretFinder';
import { shownUrl } from '@ext/http/shared/urlParams';
import {
  fillJson,
  fillText,
  parseTemplate,
  renameReferences,
  VARIABLE_REFERENCE,
  type Filled,
  type VariableScope
} from '@ext/http/shared/variables';
import type {
  ScriptBody,
  ScriptHeader,
  ScriptRequest,
  ScriptRequestChanges,
  ScriptVariable
} from './script.types';
import { isSameHeader } from './scriptRules';

// A request as a script sees it, and the request after the script. A script works on text that is filled in, except for
// secrets: those stay the `{{name}}` they are written as, and are filled in once it is done.

interface Secrets {
  /** Of the environment. A captured value is given as it is: a script may compute with it. */
  names: ReadonlySet<string>;
  /** Those the request uses. */
  used: Set<string>;
}

/** The text with each secret as a reference to it. */
function visibleText(text: MarkedText, { names, used }: Secrets): string {
  return segmentsOf(text)
    .map(segment => {
      const secrets = segment.names.filter(name => names.has(name));
      for (const name of secrets) used.add(name);
      return secrets.length === 0 ? segment.text : secrets.map(name => `{{${name}}}`).join('');
    })
    .join('');
}

/** What cannot be filled in yet stays as it is written: the script may set the variable that is missing. */
const visible = (filled: Filled<MarkedText>, written: string, secrets: Secrets): string =>
  filled.ok ? visibleText(filled.value, secrets) : written;

function visibleBody(body: HttpBody, scope: VariableScope, secrets: Secrets): ScriptBody {
  switch (body.kind) {
    case 'json':
      return { text: visible(fillJson(body.text, scope), body.text, secrets) };
    case 'text':
      return { text: visible(fillText(body.text, scope), body.text, secrets) };
    case 'form': {
      const filled = fillForm(body.fields, scope);
      return filled.ok
        ? { text: visibleText(filled.value, secrets) }
        : { problem: 'A field of the form uses a variable that has no value yet.' };
    }
    case 'multipart':
      return { problem: 'A script cannot read a body of several parts.' };
    case 'file':
      return { problem: 'A script cannot read a body that is a file.' };
    case 'unsupported':
      return { problem: 'This version of Darang does not know this kind of body.' };
    default:
      return body satisfies never;
  }
}

const isUsed = ({ enabled, name, value }: HttpField): boolean =>
  enabled !== false && (name.trim() !== '' || value !== '');

export interface SeenRequest {
  request: ScriptRequest;
  /** The names of the secrets it uses. */
  secrets: ReadonlySet<string>;
}

export function visibleRequest(
  request: HttpRequestTemplate,
  scope: VariableScope,
  secretNames: ReadonlySet<string>
): SeenRequest {
  const secrets: Secrets = { names: secretNames, used: new Set() };
  const url = fillUrl(request.url, request.params, scope, {
    isSocket: request.socket !== undefined
  });
  const seen: ScriptRequest = {
    method: request.socket ? 'GET' : request.method.trim(),
    url: url.ok ? visibleText(url.value.url, secrets) : shownUrl(request),
    headers: request.headers.filter(isUsed).map(({ name, value }): ScriptHeader => ({
      name: visible(fillText(name.trim(), scope), name.trim(), secrets),
      value: visible(fillText(value, scope), value, secrets)
    })),
    ...(request.body && { body: visibleBody(request.body, scope, secrets) })
  };
  return { request: seen, secrets: secrets.used };
}

/** Every variable by its value, and the names of those that hold a secret instead. */
export function visibleVariables(
  names: Iterable<string>,
  scope: VariableScope,
  { names: secretNames, findSecrets }: { names: ReadonlySet<string>; findSecrets: SecretFinder }
): { variables: ScriptVariable[]; secretNames: string[] } {
  const variables: ScriptVariable[] = [];
  const secrets = new Set(secretNames);
  for (const name of new Set(names)) {
    if (secrets.has(name)) continue;
    const filled = fillText(`{{${name}}}`, scope);
    if (!filled.ok) continue;
    const holdsSecret =
      filled.value.secrets.some(span => span.names.some(used => secretNames.has(used))) ||
      findSecrets(filled.value.text).secrets.length > 0;
    if (holdsSecret) secrets.add(name);
    else variables.push({ name, value: filled.value.text });
  }
  return { variables, secretNames: [...secrets] };
}

const referencesIn = (text: string): string[] =>
  parseTemplate(text).flatMap(part => (part.kind === 'variable' ? [part.name] : []));

/** As `VARIABLE_REFERENCE`, to test with: that one remembers where it was. */
const VARIABLE_REFERENCE_TEXT = new RegExp(VARIABLE_REFERENCE.source);

/** Of a reference that is only text. No variable of the user's starts with `$`. */
const LITERAL = '$script-text-';

export interface ChangedRequest {
  request: HttpRequestTemplate;
  scope: VariableScope;
}

/**
 * The request with what the script changed. What it wrote is a template again, but only for the names its code or the
 * parts it sees refer to: a script puts texts of servers together, and a reply that says `{{apiToken}}` must not
 * receive the token.
 */
export function changedRequest(
  { request, scope }: ChangedRequest,
  code: string,
  seen: SeenRequest,
  { method, url, headers, body }: ScriptRequestChanges
): ChangedRequest {
  const known = new Set([
    ...referencesIn(code),
    ...referencesIn(shownUrl(request)),
    ...request.headers.filter(isUsed).flatMap(({ value }) => referencesIn(value)),
    ...referencesIn(JSON.stringify(request.body ?? '')),
    ...seen.secrets
  ]);
  const literals = new Map<string, string>();
  const written = (text: string): string => {
    const renamed = new Map<string, string>();
    for (const name of referencesIn(text)) {
      if (known.has(name)) continue;
      const placeholder = `${LITERAL}${literals.size}`;
      literals.set(placeholder, `{{${name}}}`);
      renamed.set(name, placeholder);
    }
    return renamed.size === 0 ? text : renameReferences(text, renamed);
  };

  const changed: HttpRequestTemplate = { ...request };
  if (method !== undefined) changed.method = method;
  if (url !== undefined) {
    changed.url = written(url);
    changed.params = [];
  }
  if (headers.length > 0) {
    // By the names as the script saw them, which can come from variables.
    const names = seen.request.headers.map(({ name }) => name);
    const used = request.headers.filter(isUsed);
    changed.headers = [
      ...used.filter(
        (_, index) => !headers.some(change => isSameHeader(change.name, names[index]))
      ),
      ...headers.flatMap((change, index): HttpField[] =>
        change.kind === 'set'
          ? [{ id: `script-${index}`, name: change.name, value: written(change.value) }]
          : []
      )
    ];
  }
  if (body?.kind === 'none') changed.body = undefined;
  if (body?.kind === 'text') changed.body = textBody(request.body, body.text, written);
  return {
    request: changed,
    scope: name => {
      const literal = literals.get(name);
      return literal === undefined ? scope(name) : { value: literal, kind: 'text' };
    }
  };
}

/** An encoded form and nothing else, once its references are out of the way. */
const FORM_TEXT = /^[\w.~!*'()%+&=\uE000\uE001-]*$/;

/**
 * The fields of an encoded form, so that a secret in one is encoded like the rest. A reference that shows only once a
 * field is decoded was sent as text, and stays that.
 */
function formFields(text: string, written: (text: string) => string): HttpField[] | undefined {
  const references: string[] = [];
  const bare = text.replace(VARIABLE_REFERENCE, reference => {
    references.push(written(reference));
    return `\uE000${references.length - 1}\uE001`;
  });
  if (!FORM_TEXT.test(bare)) return undefined;
  const decoded = [...new URLSearchParams(bare)];
  if (decoded.some(pair => pair.some(part => VARIABLE_REFERENCE_TEXT.test(part)))) return undefined;
  const restore = (part: string): string =>
    part.replace(/\uE000(\d+)\uE001/g, (_, index: string) => references[Number(index)] ?? '');
  return decoded.map(([name, value], index) => ({
    id: `script-${index}`,
    name: restore(name),
    value: restore(value)
  }));
}

/** The new text is sent as what the body was. */
function textBody(
  body: HttpBody | undefined,
  text: string,
  written: (text: string) => string
): HttpBody {
  switch (body?.kind) {
    case 'json':
    case 'text':
      return { ...body, text: written(text) };
    case 'form': {
      const fields = formFields(text, written);
      return fields
        ? { ...body, fields }
        : { kind: 'text', text: written(text), contentType: 'application/x-www-form-urlencoded' };
    }
    default:
      return { kind: 'text', text: written(text) };
  }
}
