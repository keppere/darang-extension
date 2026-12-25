import type { HttpAuth, HttpBody, HttpField, HttpRequestTemplate } from './collection.types';
import { holdsLiteralCredential, isCredentialHeader } from './headers';
import { walkJson, type JsonVisitor } from './jsonWalk';
import { URL_PASSWORD } from './literalSecrets';
import { SECRET_MASK } from './markedText';
import { createSecretFinder, maskSecrets } from './secretFinder';
import { isCredentialName } from './transfer/credentialNames';
import { hasLiteralText, parseTemplate, VARIABLE_REFERENCE } from './variables';

/** Longer requests are kept without their body: a thousand of them would fill the local database. */
export const MAX_TEMPLATE_CHARS = 64 * 1024;

/** `en` or `1` is no session, and would be masked wherever a URL has it. */
const MIN_COOKIE_CHARS = 6;

const nothing = (): void => undefined;
const IGNORE_ALL: JsonVisitor = { open: nothing, close: nothing, key: nothing, scalar: nothing };

export interface HistoryTemplate {
  template: HttpRequestTemplate;
  isBodyLeftOut: boolean;
  /** The credentials that were masked. */
  hidden: string[];
}

/** Masks what is typed into a request itself. References to variables stay. */
class LiteralMask {
  readonly hidden: string[] = [];

  readonly mask = (text: string): string =>
    parseTemplate(text)
      .map(part => {
        if (part.kind === 'variable') return `{{${part.name}}}`;
        if (part.text.trim() === '') return part.text;
        if (part.text !== SECRET_MASK) this.hidden.push(part.text.trim());
        return SECRET_MASK;
      })
      .join('');

  field<T extends Pick<HttpField, 'name' | 'value'>>(field: T): T {
    return isCredentialName(field.name, field.value) && hasLiteralText(field.value)
      ? { ...field, value: this.mask(field.value) }
      : field;
  }

  header(header: HttpField): HttpField {
    if (!isCredentialHeader(header.name)) return this.field(header);
    if (!holdsLiteralCredential(header)) return header;
    // A reply can repeat the token without its scheme, or one cookie without its name.
    const parts =
      header.name.trim().toLowerCase() === 'cookie'
        ? header.value
            .split(';')
            .map(pair => pair.slice(pair.indexOf('=') + 1).trim())
            .filter(value => value.length >= MIN_COOKIE_CHARS)
        : [header.value.replace(/^\s*[\w-]+\s+/, '')];
    for (const part of parts) this.mask(part);
    return { ...header, value: this.mask(header.value) };
  }

  url(url: string): string {
    const password = URL_PASSWORD.exec(url.trim())?.[1];
    const shown =
      password !== undefined && hasLiteralText(password)
        ? url.replace(`:${password}@`, `:${this.mask(password)}@`)
        : url;
    return maskQuery(shown, this.mask);
  }

  auth(auth: HttpAuth): HttpAuth {
    switch (auth.kind) {
      case 'basic':
        return { ...auth, password: this.mask(auth.password) };
      case 'bearer':
        return { ...auth, token: this.mask(auth.token) };
      case 'api-key':
        return { ...auth, value: this.mask(auth.value) };
      case 'oauth2':
        return { ...auth, clientSecret: this.mask(auth.clientSecret) };
      case 'none':
      case 'inherit':
      case 'unsupported':
        return auth;
      default:
        return auth satisfies never;
    }
  }

  body(body: HttpBody): HttpBody {
    switch (body.kind) {
      case 'json':
      case 'text':
        return { ...body, text: this.jsonText(body.text) };
      case 'form':
        return { ...body, fields: body.fields.map(field => this.field(field)) };
      case 'multipart':
        return {
          ...body,
          parts: body.parts.map(part => (part.kind === 'text' ? this.field(part) : part))
        };
      case 'file':
      case 'unsupported':
        return body;
      default:
        return body satisfies never;
    }
  }

  /** Whether a body holds a credential where it cannot be masked for certain. */
  hasUnmasked(body: HttpBody): boolean {
    if ((body.kind !== 'text' && body.kind !== 'json') || isJson(body.text)) return false;
    const found = [...credentialsIn(body.text)].filter(value => value !== SECRET_MASK);
    this.hidden.push(...found);
    return found.length > 0;
  }

  /** `"password": "…"`, found by its name. */
  private jsonText(text: string): string {
    return text.replace(
      /"([^"\\\r\n]{1,100})"(\s{0,20}:\s{0,20})"((?:[^"\\]|\\.)*)"/g,
      (written, name: string, colon: string, value: string) =>
        isCredentialName(name, value) && hasLiteralText(value)
          ? `"${name}"${colon}"${this.mask(value)}"`
          : written
    );
  }
}

const MARKUP_VALUE =
  /<(?:[\w.-]+:)?([\w.-]+)(?:\s[^<>]*)?>\s*(?:<!\[CDATA\[)?((?:\{\{[^{}]*\}\}|[^\s<])+)/g;
/** The value is only looked at: in `Note: password=x` it holds the next name. */
const NAMED_VALUE =
  /(?<![\w.-])([\w.-]+)["'\]]{0,2}\s{0,20}[=:](?=\s{0,20}(?:"{1,3}([^"]{0,200})|'([^']{0,200})|((?:\{\{[^{}]{1,200}\}\}|[^\s&,;<"']){1,200})))/g;

/** The credentials in a text whose format is not known: `name=value`, `name: value` and `<name>value`. */
function* credentialsIn(text: string): Generator<string> {
  for (const [, name, ...values] of [
    ...text.matchAll(MARKUP_VALUE),
    ...text.matchAll(NAMED_VALUE)
  ]) {
    const value = values.find(Boolean) ?? '';
    if (isCredentialName(name, value) && hasLiteralText(value)) yield value;
  }
}

/** With variables in it too, whose values are not known here. */
const isJson = (text: string): boolean =>
  walkJson(text.replace(VARIABLE_REFERENCE, '0'), IGNORE_ALL) === 'complete';

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    // A percent sign that encodes nothing is part of the name.
    return text;
  }
};

/** Masks the values of query parameters that are credentials by their name, or by one of `names`. */
function maskQuery(
  url: string,
  mask: (value: string) => string,
  names: readonly string[] = []
): string {
  const start = /[?&]([^=&#?]+)=/g;
  let shown = '';
  let copied = 0;
  let end = 0;
  for (let found = start.exec(url); found; found = start.exec(url)) {
    const from = start.lastIndex;
    // A value can be an address with parameters of its own, which end where it does.
    const isWithin = from <= end;
    if (!isWithin) {
      const length = url.slice(from).search(/[&#]/);
      end = length === -1 ? url.length : from + length;
    }
    if (from === end) continue;
    const name = decoded(found[1]);
    const value = url.slice(from, end);
    const encoded = !isWithin && value.includes('%') ? decoded(value) : '';
    const isCredential =
      names.includes(name) ||
      // The beginning tells a token, and a long address would be read again for every name in it.
      isCredentialName(name, value.slice(0, 400)) ||
      maskQuery(encoded, mask, names) !== encoded;
    if (!isCredential) continue;
    shown += url.slice(copied, from) + mask(value);
    copied = end;
    start.lastIndex = end;
  }
  return shown + url.slice(copied);
}

/** A request as the history keeps it: with its variables' names, and without the credentials typed into it. */
export function historyTemplate(request: HttpRequestTemplate): HistoryTemplate {
  const literals = new LiteralMask();
  const template: HttpRequestTemplate = {
    ...request,
    url: literals.url(request.url),
    params: request.params.map(param => literals.field(param)),
    headers: request.headers.map(header => literals.header(header)),
    body: request.body && literals.body(request.body),
    auth: request.auth && literals.auth(request.auth)
  };
  const { body } = template;
  const isBodyLeftOut =
    body !== undefined &&
    (JSON.stringify(template).length > MAX_TEMPLATE_CHARS || literals.hasUnmasked(body));
  return {
    template: isBodyLeftOut ? { ...template, body: undefined } : template,
    isBodyLeftOut,
    hidden: [...new Set(literals.hidden)]
  };
}

/** The URL of a send, whose secrets are masked already, without the other credentials of its request. */
export function historyUrl(
  url: string,
  { auth }: HttpRequestTemplate,
  hidden: readonly string[]
): string {
  const keyName = auth?.kind === 'api-key' && auth.placement === 'query' ? [auth.name.trim()] : [];
  const findHidden = createSecretFinder(hidden.map(value => ({ name: '', value })));
  return maskSecrets(
    maskQuery(url, () => SECRET_MASK, keyName),
    findHidden
  );
}

/** Whether an earlier request has gaps where its credentials were. */
export const hasHiddenValues = (template: HttpRequestTemplate): boolean =>
  JSON.stringify(template).includes(SECRET_MASK);
