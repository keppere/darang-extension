import type { HttpAuth, HttpBody, HttpField, HttpRequestTemplate } from './collection.types';
import { holdsLiteralCredential, isCredentialHeader } from './headers';
import { URL_PASSWORD } from './literalSecrets';
import { SECRET_MASK } from './markedText';
import { createSecretFinder, maskSecrets } from './secretFinder';
import { isCredentialName } from './transfer/credentialNames';
import { hasLiteralText, parseTemplate } from './variables';

/** Longer requests are kept without their body: a thousand of them would fill the local database. */
export const MAX_TEMPLATE_CHARS = 64 * 1024;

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
    return holdsLiteralCredential(header) ? { ...header, value: this.mask(header.value) } : header;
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
  return url.replace(
    /([?&])([^=&#?]+)=([^&#]+)/g,
    (written, separator, name: string, value: string) =>
      names.includes(decoded(name)) || isCredentialName(decoded(name), value)
        ? `${separator}${name}=${mask(value)}`
        : written
  );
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
  const isBodyLeftOut =
    request.body !== undefined && JSON.stringify(template).length > MAX_TEMPLATE_CHARS;
  return {
    template: isBodyLeftOut ? { ...template, body: undefined } : template,
    isBodyLeftOut,
    hidden: literals.hidden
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
