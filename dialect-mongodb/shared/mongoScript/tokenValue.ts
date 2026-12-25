import type { Token } from 'acorn';

/** A token's word or text, which acorn sets but leaves out of its types. */
export function tokenValue(token: Token | undefined): unknown {
  return token && 'value' in token ? token.value : undefined;
}
