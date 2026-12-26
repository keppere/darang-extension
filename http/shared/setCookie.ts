export type SameSite = 'strict' | 'lax' | 'none';

/** A `Set-Cookie` header as written, before it is checked against the URL that sent it. */
export interface ParsedSetCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  /** Milliseconds since 1970. `Max-Age` wins over `Expires`. A past time deletes the cookie. */
  expiresAt?: number;
  isSecure: boolean;
  isHttpOnly: boolean;
  /** `lax` when the header does not say. */
  sameSite: SameSite;
}

const MAX_COOKIE_BYTES = 4096;
const MAX_ATTRIBUTE_LENGTH = 1024;
/** Anything but a tab and what fits in one byte, which is all a `Cookie` header can carry back. */
const UNSENDABLE_CHARACTERS = /[^\t\x20-\x7e\x80-\xff]/;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** A cookie date, read as RFC 6265 section 5.1.1 says: the parts in any order, whatever separates them. */
export function parseCookieDate(text: string): number | undefined {
  let time: [number, number, number] | undefined;
  let day: number | undefined;
  let month: number | undefined;
  let year: number | undefined;
  for (const token of text.split(/[\t\x20-/;-@[-`{-~]+/)) {
    const clock = /^(\d{1,2}):(\d{1,2}):(\d{1,2})(?:\D|$)/.exec(token);
    if (!time && clock) {
      time = [Number(clock[1]), Number(clock[2]), Number(clock[3])];
      continue;
    }
    const dayText = /^(\d{1,2})(?:\D|$)/.exec(token);
    if (day === undefined && dayText) {
      day = Number(dayText[1]);
      continue;
    }
    const monthIndex = MONTHS.indexOf(token.slice(0, 3).toLowerCase());
    if (month === undefined && monthIndex !== -1) {
      month = monthIndex;
      continue;
    }
    const yearText = /^(\d{2,4})(?:\D|$)/.exec(token);
    if (year === undefined && yearText) year = Number(yearText[1]);
  }
  if (!time || day === undefined || month === undefined || year === undefined) return undefined;
  if (year >= 70 && year <= 99) year += 1900;
  else if (year <= 69) year += 2000;
  const [hour, minute, second] = time;
  if (day < 1 || day > 31 || year < 1601 || hour > 23 || minute > 59 || second > 59) {
    return undefined;
  }
  const date = new Date(Date.UTC(year, month, day, hour, minute, second));
  return date.getUTCDate() === day ? date.getTime() : undefined;
}

export function parseSetCookie(header: string, now: number): ParsedSetCookie | undefined {
  if (UNSENDABLE_CHARACTERS.test(header)) return undefined;
  const [pair, ...attributes] = header.split(';');
  const equals = pair.indexOf('=');
  if (equals === -1) return undefined;
  const name = pair.slice(0, equals).trim();
  const value = pair.slice(equals + 1).trim();
  if (name === '' || name.length + value.length > MAX_COOKIE_BYTES) return undefined;

  const cookie: ParsedSetCookie = {
    name,
    value,
    isSecure: false,
    isHttpOnly: false,
    sameSite: 'lax'
  };
  let maxAge: number | undefined;
  for (const attribute of attributes) {
    const separator = attribute.indexOf('=');
    const key = (separator === -1 ? attribute : attribute.slice(0, separator)).trim().toLowerCase();
    const setting = separator === -1 ? '' : attribute.slice(separator + 1).trim();
    if (setting.length > MAX_ATTRIBUTE_LENGTH) continue;
    switch (key) {
      case 'domain':
        cookie.domain = setting.replace(/^\./, '') || cookie.domain;
        break;
      case 'path':
        cookie.path = setting.startsWith('/') ? setting : undefined;
        break;
      case 'expires':
        cookie.expiresAt = parseCookieDate(setting) ?? cookie.expiresAt;
        break;
      case 'max-age':
        if (/^-?\d+$/.test(setting)) maxAge = Number(setting);
        break;
      case 'secure':
        cookie.isSecure = true;
        break;
      case 'httponly':
        cookie.isHttpOnly = true;
        break;
      case 'samesite': {
        const mode = setting.toLowerCase();
        cookie.sameSite = mode === 'strict' || mode === 'none' ? mode : 'lax';
        break;
      }
    }
  }
  if (maxAge !== undefined) cookie.expiresAt = maxAge <= 0 ? 0 : now + maxAge * 1000;
  return cookie;
}
