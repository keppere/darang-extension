import { tokenize, type Token } from '@host/shared/sql';

/** The parts of the stored text of a view or trigger. The editors show the body: a save keeps the rest from here. */
export interface StoredModule {
  /** What is written before `CREATE`, usually a comment, and the comments between `CREATE` and the kind. */
  before: string;
  /** A view's own names for its columns, with their parentheses. */
  columns?: string;
  /** What follows the first `WITH`, one text per option. */
  options: string[];
  isNotForReplication: boolean;
  body: string;
}

const isPunctuation = (token: Token, value: string) => token.value === value;

/** The end of the header: the `AS` before the body, not the one of `WITH EXECUTE AS`. */
function bodyStart(tokens: Token[], from: number): number {
  let depth = 0;
  for (let i = from; i < tokens.length; i++) {
    if (isPunctuation(tokens[i], '(')) depth++;
    else if (isPunctuation(tokens[i], ')')) depth--;
    else if (depth === 0 && isWord(tokens[i], 'as') && !isWord(tokens[i - 1], 'execute', 'exec')) {
      return i;
    }
  }
  return -1;
}

function isWord(token: Token | undefined, ...words: string[]): boolean {
  return token !== undefined && words.includes(token.value.toLowerCase());
}

function optionTexts(header: Token[]): string[] {
  const start = header.findIndex(token => isWord(token, 'with'));
  if (start < 0) return [];
  const rest = header.slice(start + 1);
  const end = rest.findIndex(token => isWord(token, 'for', 'after', 'instead'));
  const options = end < 0 ? rest : rest.slice(0, end);
  if (options.length === 0) return [];
  // From the words, without the comments between them: a `--` would take the rest of the line with it.
  const texts: string[][] = [[]];
  for (const token of options) {
    if (isPunctuation(token, ',')) texts.push([]);
    else texts[texts.length - 1].push(token.value);
  }
  return texts.map(words => words.join(' '));
}

/** Reads the text of `sys.sql_modules`; text that is no `CREATE` of this kind is all body. */
export function readModule(raw: string, kind: 'view' | 'trigger'): StoredModule {
  const all = tokenize(raw, 'mssql').filter(token => token.type !== 'whitespace');
  const tokens = all.filter(token => token.type !== 'comment');
  const create = tokens.findIndex(token => isWord(token, 'create'));
  const name = tokens.findIndex((token, i) => i > create && isWord(token, kind)) + 1;
  const as = create < 0 || name === 0 ? -1 : bodyStart(tokens, name);
  if (as < 0) return { before: '', options: [], isNotForReplication: false, body: raw.trim() };

  const { start } = tokens[create];
  const header = tokens.slice(name, as);
  const open = kind === 'view' ? header.findIndex(token => isPunctuation(token, '(')) : -1;
  const close = header.findIndex(token => isPunctuation(token, ')'));
  const isInColumns = (token: Token) =>
    open >= 0 && token.start > header[open].start && token.end < header[close].end;
  // The header is written anew, so what is said in it goes above it.
  const inner = all.filter(
    token =>
      token.type === 'comment' &&
      token.start > start &&
      token.end <= tokens[as].start &&
      !isInColumns(token)
  );
  return {
    before: raw.slice(0, start) + inner.map(token => `${token.value.trimEnd()}\n`).join(''),
    columns: open < 0 ? undefined : raw.slice(header[open].start, header[close].end),
    options: optionTexts(header),
    isNotForReplication: header.some(
      (token, i) => isWord(token, 'not') && isWord(header[i + 1], 'for')
    ),
    body: raw.slice(tokens[as].end).trim()
  };
}
