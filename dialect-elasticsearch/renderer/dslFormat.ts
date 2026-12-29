import {
  consoleTokens,
  parseConsoleRequest,
  splitConsoleBlocks,
  takesJsonLines,
  type ConsoleToken
} from '@ext/dialect-elasticsearch/shared/consoleRequest';

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Breaks and indents valid JSON as `JSON.stringify` does, with every key, number and string as it is written. */
function indentJson(tokens: readonly ConsoleToken[]): string {
  const parts = tokens.filter(({ kind }) => kind !== 'space').map(({ text }) => text);
  let depth = 0;
  let out = '';
  const breakLine = () => (out += `\n${'  '.repeat(depth)}`);
  parts.forEach((part, at) => {
    const closes = part === '}' || part === ']';
    const isEmpty = closes && /^[{[]$/.test(parts[at - 1] ?? '');
    if (closes) {
      depth--;
      if (!isEmpty) breakLine();
    }
    out += part === ':' ? ': ' : part;
    if (part === ',') breakLine();
    if (part === '{' || part === '[') {
      depth++;
      if (!/^[}\]]$/.test(parts[at + 1] ?? '')) breakLine();
    }
  });
  return out;
}

function formatBlock(raw: string): string {
  const { path, body, bodyStart } = parseConsoleRequest(raw);
  const tokens = consoleTokens(raw.slice(bodyStart));
  // A comment has no place in the new lines that would surely be the right one.
  const hasComment = tokens.some(({ kind }) => kind === 'comment');
  if (hasComment || takesJsonLines(path) || !isJson(body)) return raw;
  const head = raw.slice(0, bodyStart).trimEnd();
  return `${head}${head ? '\n' : ''}${indentJson(tokens)}`;
}

/** Indents the body of every request in the text. One that is not JSON, or has comments, stays as typed. */
export function formatDslText(text: string): string {
  const blocks = splitConsoleBlocks(text);
  return blocks.length === 0 ? text : blocks.map(({ raw }) => formatBlock(raw)).join('\n\n');
}
