import type { Token } from './tokenizer';

const isWord = (token: Token): boolean => token.type === 'keyword' || token.type === 'identifier';
const ROUTINES = new Set(['function', 'procedure']);

/** Which of its own placeholders a statement defines, from the words it starts with. */
function ownForm(words: readonly string[]): RegExp | null {
  if (words[0] === 'prepare') return /^[?$]/;
  const object = words[1] === 'or' && words[2] === 'replace' ? words[3] : words[1];
  return words[0] === 'create' && ROUTINES.has(object) ? /^\$\d/ : null;
}

/**
 * `PREPARE q(int) AS … $1` and the body of `CREATE FUNCTION … BEGIN ATOMIC … $1` name the arguments of what they define.
 * Those are part of the statement, not values to ask for, so they become identifiers. `:name` stays a parameter: only the app has it.
 */
export function releaseStatementParameters(tokens: Token[]): void {
  let words: string[] = [];
  let own: RegExp | null = null;
  let blocks = 0;
  let previousWord = '';

  for (const token of tokens) {
    if (token.type === 'whitespace' || token.type === 'comment') continue;
    if (token.type === 'punctuation' && token.value === ';' && blocks === 0) {
      words = [];
      own = null;
      continue;
    }
    if (words.length < 4) {
      words.push(isWord(token) ? token.value.toLowerCase() : '');
      own = ownForm(words);
    }
    if (!own) continue;
    if (token.type === 'parameter') {
      if (own.test(token.value)) token.type = 'identifier';
    } else if (isWord(token) && words[0] === 'create') {
      const word = token.value.toLowerCase();
      // `begin` alone can name an argument.
      if (blocks === 0 ? previousWord === 'begin' && word === 'atomic' : word === 'case') blocks++;
      else if (word === 'end') blocks = Math.max(0, blocks - 1);
      previousWord = word;
    }
  }
}
