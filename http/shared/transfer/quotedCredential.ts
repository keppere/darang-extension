import { hasLiteralText } from '@ext/http/shared/variables';
import { holdsKnownToken, isCredentialName } from './credentialNames';

/** `password = 'x'`, `"token": "x"` and `set('Authorization', 'x')`: a name, and then a text in quotes. */
const NAMED_TEXT =
  /([\w-]+)(?:["'`\]]{0,2}\s{0,20}[=:]|["'`]\s{0,20},)\s{0,20}(?:"([^"\r\n]*)"|'([^'\r\n]*)'|`([^`]*)`)/g;

/** What is no credential in a text: a variable, a part that code fills in, and the scheme before either. */
const FILLED_IN = /\$\{[^}]*\}/g;
const SCHEME = /^\s*(?:basic|bearer|digest|token|apikey)(?:\s+|$)/i;

/**
 * Whether code, or a query, has a credential written into it. Only a text in quotes counts: `token = variables.get(…)`
 * names one.
 */
export function holdsQuotedCredential(code: string): boolean {
  if (holdsKnownToken(code)) return true;
  for (const [, name, ...values] of code.matchAll(NAMED_TEXT)) {
    const value = (values.find(Boolean) ?? '').replace(FILLED_IN, '').replace(SCHEME, '');
    if (isCredentialName(name, value) && hasLiteralText(value)) return true;
  }
  return false;
}
