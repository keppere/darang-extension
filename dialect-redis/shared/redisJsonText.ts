// ──────────────────────────────────────────────
// JSON as text: indented, and one match taken out of its list, without turning values into JavaScript ones.
// `JSON.parse` rounds an integer above 2^53, and what the JSON editor shows is what it saves.
// ──────────────────────────────────────────────

const TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"|[[\]{}:,]|[^\s[\]{}:,"]+/g;
/** Deeper levels share one indent, so that a text of brackets alone does not grow without end. */
const MAX_INDENT = 50;

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** `text` with a line for each value, every value as it is written; null when it is not JSON. */
export function prettyJsonText(text: string): string | null {
  if (!isJson(text)) return null;
  const parts: string[] = [];
  let depth = 0;
  let previous = '';
  const newLine = () => parts.push('\n', '  '.repeat(Math.min(depth, MAX_INDENT)));
  for (const [token] of text.matchAll(TOKEN)) {
    const isClosing = token === '}' || token === ']';
    if (isClosing) depth--;
    const isAfterOpening = previous === '{' || previous === '[';
    if (isAfterOpening ? !isClosing : isClosing || previous === ',') newLine();
    parts.push(token === ':' ? ': ' : token);
    if (token === '{' || token === '[') depth++;
    previous = token;
  }
  return parts.join('');
}

/** `[x]` → `x` as it is written; null for no match, several, or no list. */
export function singleJsonMatch(text: string): string | null {
  try {
    const matches: unknown = JSON.parse(text);
    return Array.isArray(matches) && matches.length === 1 ? text.trim().slice(1, -1).trim() : null;
  } catch {
    return null;
  }
}

/** `text` on one line, every value as it is written; null when it is not JSON. */
export function compactJsonText(text: string): string | null {
  return isJson(text) ? (text.match(TOKEN) ?? []).join('') : null;
}
