import type { HttpAuth, HttpBody, HttpField, HttpRequestTemplate } from './collection.types';
import { holdsLiteralCredential, isCredentialHeader } from './headers';
import { walkJson } from './jsonWalk';
import { SECRET_MASK } from './markedText';
import { createSecretFinder, maskSecrets } from './secretFinder';
import { isCredentialName, looksLikeToken, maskKnownTokens } from './transfer/credentialNames';
import { hasLiteralText, parseTemplate, VARIABLE_REFERENCE } from './variables';

/** Longer requests are kept without their body: a thousand of them would fill the local database. */
export const MAX_TEMPLATE_CHARS = 64 * 1024;

/** `en` or `1` is no session, and would be masked wherever a URL has it. */
const MIN_COOKIE_CHARS = 6;

/** Stands for a variable where JSON is read: right within a string, and as a number of its own. */
const REFERENCE_AS_NUMBER = '90817263544536';

const SCHEME_OF_REFERENCE = /^\s*(?:basic|bearer|digest|token|apikey)\s+(?=\{\{)/i;

/** Whether a credential is typed in. `Bearer {{token}}` names one, and a mask hides one. */
const holdsLiteral = (value: string): boolean =>
  hasLiteralText(value.replace(SCHEME_OF_REFERENCE, '').replaceAll(SECRET_MASK, ''));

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
    return isCredentialName(field.name, field.value) && holdsLiteral(field.value)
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
    return maskQuery(maskUserinfo(url, this.mask), this.mask);
  }

  auth(auth: HttpAuth): HttpAuth {
    switch (auth.kind) {
      case 'basic':
      case 'digest':
      case 'ntlm':
        return {
          ...auth,
          username: isTokenAlone(auth.username, auth.password)
            ? this.mask(auth.username)
            : auth.username,
          password: this.mask(auth.password)
        };
      case 'bearer':
        return { ...auth, token: this.mask(auth.token) };
      case 'api-key':
        return { ...auth, value: this.mask(auth.value) };
      case 'oauth2':
        return { ...auth, clientSecret: this.mask(auth.clientSecret) };
      case 'jwt':
        return {
          ...auth,
          key: this.mask(auth.key),
          claims: this.jsonText(auth.claims),
          header: auth.header === undefined ? undefined : this.jsonText(auth.header)
        };
      case 'aws':
        return {
          ...auth,
          secretAccessKey: this.mask(auth.secretAccessKey),
          sessionToken: this.mask(auth.sessionToken)
        };
      case 'oauth1':
        return {
          ...auth,
          consumerSecret: this.mask(auth.consumerSecret),
          tokenSecret: this.mask(auth.tokenSecret)
        };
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
    if (body.kind !== 'text' && body.kind !== 'json') return false;
    const found = jsonCredentials(body.text) ?? [...credentialsIn(body.text)];
    this.hidden.push(...found);
    return found.length > 0;
  }

  /** `"password": "…"`, found by its name. */
  private jsonText(text: string): string {
    return text.replace(
      /"([^"\\\r\n]{1,100})"(\s{0,20}:\s{0,20})"((?:[^"\\]|\\.)*)"/g,
      (written, name: string, colon: string, value: string) =>
        isCredentialName(name, value) && holdsLiteral(value)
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
    if (isCredentialName(name, value) && holdsLiteral(value)) yield value;
  }
}

const unquoted = (written: string): string => {
  try {
    const value: unknown = JSON.parse(written);
    return typeof value === 'string' ? value : '';
  } catch {
    // A string with an escape that JSON does not know: as it is written.
    return written.slice(1, -1);
  }
};

/** The credentials in a JSON text, in lists too; `undefined` for a text that is not JSON. */
function jsonCredentials(text: string): string[] | undefined {
  const json = text.replace(VARIABLE_REFERENCE, REFERENCE_AS_NUMBER);
  const found: string[] = [];
  const names: string[] = [];
  let name = '';
  const end = walkJson(json, {
    open(kind) {
      names.push(name);
      if (kind === 'object') name = '';
    },
    close() {
      name = names.pop() ?? '';
    },
    key(from, to) {
      name = unquoted(json.slice(from, to));
    },
    scalar(from, to) {
      if (json[from] !== '"') return;
      const value = unquoted(json.slice(from, to)).replaceAll(REFERENCE_AS_NUMBER, '{{x}}');
      if (!isCredentialName(name, value) || !holdsLiteral(value)) return;
      for (const part of parseTemplate(value)) if (part.kind === 'text') found.push(part.text);
    }
  });
  return end === 'complete' ? found : undefined;
}

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    // A percent sign that encodes nothing is part of the name.
    return text;
  }
};

/** Some APIs take the key as the user name, with no password. */
const isTokenAlone = (username: string, password: string): boolean =>
  password === '' && looksLikeToken(decoded(username));

const USERINFO = /^(\s*[^/?#\\]*:\/\/)([^/?#\\]*)@/;

function maskUserinfo(url: string, mask: (value: string) => string): string {
  return url.replace(USERINFO, (_, scheme: string, userinfo: string) => {
    const colon = userinfo.indexOf(':');
    const username = colon === -1 ? userinfo : userinfo.slice(0, colon);
    const password = colon === -1 ? '' : userinfo.slice(colon + 1);
    const shownName = isTokenAlone(username, password) ? mask(username) : username;
    const shownPassword = hasLiteralText(password) ? mask(password) : password;
    return `${scheme}${shownName}${colon === -1 ? '' : ':'}${shownPassword}@`;
  });
}

/** An address in an address in an address: what is deeper is taken for a credential. */
const MAX_ADDRESS_DEPTH = 4;

/** Masks the values of query parameters, and of a fragment written like them, that are credentials by their name, or by one of `names`. */
function maskQuery(
  url: string,
  mask: (value: string) => string,
  names: readonly string[] = [],
  depth = 0
): string {
  const start = /[?&#]([^=&#?]+)=/g;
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
      (encoded.includes('=') &&
        (depth === MAX_ADDRESS_DEPTH || maskQuery(encoded, mask, names, depth + 1) !== encoded));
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
    // A WebSocket keeps the body it had as an ordinary request, and does not send it.
    body: request.socket ? undefined : request.body && literals.body(request.body),
    auth: request.auth && literals.auth(request.auth),
    // The messages it could send say nothing of what was sent, and can hold credentials.
    ...(request.socket ? { socket: { ...request.socket, messages: undefined } } : {})
  };
  const { body } = template;
  const isBodyLeftOut =
    body !== undefined &&
    // What it finds is masked elsewhere too, so it comes first.
    (literals.hasUnmasked(body) || JSON.stringify(template).length > MAX_TEMPLATE_CHARS);
  return {
    template: isBodyLeftOut ? { ...template, body: undefined } : template,
    isBodyLeftOut,
    hidden: [...new Set(literals.hidden)]
  };
}

/** The request's own values as the history keeps them. */
export function historyValues(values: readonly HttpField[]): HttpField[] {
  const literals = new LiteralMask();
  return values.map(value => {
    const masked = literals.field(value);
    return { ...masked, value: maskKnownTokens(masked.value) };
  });
}

/** Masks the credentials typed into a request wherever a text holds them. */
export const maskHidden = (text: string, hidden: readonly string[]): string =>
  maskSecrets(text, createSecretFinder(hidden.map(value => ({ name: '', value }))));

/** The URL of a send, whose secrets are masked already, without the other credentials of its request. */
export function historyUrl(
  url: string,
  { auth }: HttpRequestTemplate,
  hidden: readonly string[]
): string {
  const keyName = auth?.kind === 'api-key' && auth.placement === 'query' ? [auth.name.trim()] : [];
  return maskHidden(
    maskQuery(
      maskUserinfo(url, () => SECRET_MASK),
      () => SECRET_MASK,
      keyName
    ),
    hidden
  );
}

/** Whether a body holds a credential itself, which would be saved and synced as plain text. A long one is not read. */
export function holdsTypedCredential(body: HttpBody | undefined): boolean {
  if (!body) return false;
  const isLong = 'text' in body && body.text.length > MAX_TEMPLATE_CHARS;
  if (isLong || JSON.stringify(body).length > MAX_TEMPLATE_CHARS) return false;
  const literals = new LiteralMask();
  return literals.hasUnmasked(literals.body(body)) || literals.hidden.length > 0;
}

/**
 * The text of a reply without the credentials it names, for a place that syncs. `undefined` when one is where it cannot
 * be masked for certain. `hidden` are the credentials of its request, which a server can repeat.
 */
export function maskedReplyText(text: string, hidden: readonly string[]): string | undefined {
  const literals = new LiteralMask();
  const body = literals.body({ kind: 'json', text });
  if (body.kind !== 'json' || literals.hasUnmasked(body)) return undefined;
  const values = [...hidden, ...literals.hidden].filter(value => value.length >= MIN_COOKIE_CHARS);
  return maskKnownTokens(maskHidden(body.text, values));
}

/** Whether an earlier request has gaps where its credentials were. */
export const hasHiddenValues = (
  template: HttpRequestTemplate,
  values: readonly HttpField[] = []
): boolean => JSON.stringify([template, values]).includes(SECRET_MASK);
