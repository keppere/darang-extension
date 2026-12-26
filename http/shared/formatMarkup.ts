import { MAX_FORMATTED_CHARS, TooLong } from './formatJson';

type Token =
  | { kind: 'open' | 'close' | 'single'; name: string; text: string }
  | { kind: 'text' | 'verbatim'; text: string };

const MAX_INDENT = 50;
const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr'
]);
/** Their content is no markup, or its spaces matter. */
const VERBATIM_ELEMENTS = new Set(['script', 'style', 'pre', 'textarea']);
const NAME = /[^\s/>]+/y;

/** Past the `>` that ends a tag, or -1. One inside quotes does not. */
function endOfTag(text: string, start: number): number {
  let position = start;
  while (position < text.length) {
    const character = text[position];
    if (character === '>') return position + 1;
    if (character === '"' || character === "'") {
      position = text.indexOf(character, position + 1);
      if (position === -1) return -1;
    }
    position++;
  }
  return -1;
}

const after = (text: string, end: string, start: number): number => {
  const at = text.indexOf(end, start);
  return at === -1 ? -1 : at + end.length;
};

/** A tag, comment or declaration at `start`, and where it ends. Whatever does not end takes the rest of the text. */
function readMarkup(text: string, start: number, isHtml: boolean): { token: Token; end: number } {
  const rest = { token: { kind: 'text' as const, text: text.slice(start) }, end: text.length };
  const upTo = (end: number): { token: Token; end: number } =>
    end === -1 ? rest : { token: { kind: 'verbatim', text: text.slice(start, end) }, end };
  if (text.startsWith('<!--', start)) return upTo(after(text, '-->', start + 4));
  if (text.startsWith('<![CDATA[', start)) return upTo(after(text, ']]>', start + 9));
  if (text.startsWith('<?', start)) return upTo(after(text, '?>', start + 2));
  if (text.startsWith('<!', start)) return upTo(endOfTag(text, start + 2));
  const isClose = text[start + 1] === '/';
  NAME.lastIndex = start + (isClose ? 2 : 1);
  const written = NAME.exec(text)?.[0];
  const end = endOfTag(text, start + 1);
  if (end === -1 || written === undefined) return rest;
  const name = isHtml ? written.toLowerCase() : written;
  const tag = text.slice(start, end);
  if (isClose) return { token: { kind: 'close', name, text: tag }, end };
  if (tag.endsWith('/>') || (isHtml && VOID_ELEMENTS.has(name))) {
    return { token: { kind: 'single', name, text: tag }, end };
  }
  return { token: { kind: 'open', name, text: tag }, end };
}

function* tokensOf(text: string, isHtml: boolean): Generator<Token> {
  // A `<` before anything else is text.
  const tagStart = /<[a-z_:/!?]/gi;
  let position = 0;
  while (position < text.length) {
    tagStart.lastIndex = position;
    const next = tagStart.exec(text)?.index ?? text.length;
    if (next > position) {
      yield { kind: 'text', text: text.slice(position, next) };
      position = next;
      continue;
    }
    const { token, end } = readMarkup(text, position, isHtml);
    position = end;
    if (isHtml && token.kind === 'open' && VERBATIM_ELEMENTS.has(token.name)) {
      const closing = new RegExp(`</${token.name}\\s*>`, 'gi');
      closing.lastIndex = end;
      const close = closing.exec(text);
      position = close ? closing.lastIndex : text.length;
      yield { kind: 'verbatim', text: text.slice(end - token.text.length, position) };
      continue;
    }
    yield token;
  }
}

function layOut(text: string, { isHtml }: { isHtml: boolean }): string | undefined {
  const lines: string[] = [];
  let length = 0;
  let depth = 0;
  let hasMarkup = false;
  let previous: Token['kind'] | undefined;
  /** The last line is an open tag, with its text perhaps, that its close tag may join. */
  let openName: string | undefined;
  const count = (added: number): void => {
    length += added;
    if (length > MAX_FORMATTED_CHARS) throw new TooLong();
  };
  const add = (line: string): void => {
    const indented = '  '.repeat(Math.min(depth, MAX_INDENT)) + line;
    lines.push(indented);
    count(indented.length + 1);
  };
  const join = (added: string): void => {
    lines[lines.length - 1] += added;
    count(added.length);
  };
  for (const token of tokensOf(text, isHtml)) {
    if (token.kind !== 'text') hasMarkup = true;
    switch (token.kind) {
      case 'open':
        add(token.text);
        depth++;
        openName = token.name;
        break;
      case 'close':
        depth = Math.max(0, depth - 1);
        if (openName === token.name) join(token.text);
        else add(token.text);
        openName = undefined;
        break;
      case 'text': {
        const shown = token.text.trim();
        if (shown === '') continue;
        if (openName !== undefined && previous === 'open' && !shown.includes('\n')) {
          join(shown);
        } else {
          for (const line of shown.split('\n')) add(line.trim());
          openName = undefined;
        }
        break;
      }
      case 'single':
      case 'verbatim':
        add(token.text);
        openName = undefined;
        break;
      default:
        token satisfies never;
    }
    previous = token.kind;
  }
  return hasMarkup ? lines.join('\n') : undefined;
}

/**
 * XML or HTML with a line for each element; one that holds only a short text keeps it on its line. `undefined` when it has no
 * markup or would become too long. It is for reading: spaces between elements are not kept.
 */
export function formatMarkup(text: string, options: { isHtml: boolean }): string | undefined {
  try {
    return layOut(text, options);
  } catch (err) {
    if (err instanceof TooLong) return undefined;
    throw err;
  }
}
