/** What is kept of a log: the last lines, so a chatty pod cannot take the window's memory. */
export const MAX_LOG_LINES = 20_000;
/** What is drawn of the kept lines. */
export const SHOWN_LOG_LINES = 2_000;

/** What the foot of a log says about its lines: how many there are, how many are drawn, and that older ones are gone. */
export function logCountText(count: {
  matched: number;
  kept: number;
  isFiltered: boolean;
}): string {
  const lines = (n: number) => n.toLocaleString('en-US');
  const isCut = count.kept >= MAX_LOG_LINES;
  const kept = `${isCut ? `the last ${lines(count.kept)}` : lines(count.kept)} lines`;
  const total = count.isFiltered ? `${lines(count.matched)} of ${kept}` : kept;
  const notes = [
    ...(count.matched > SHOWN_LOG_LINES
      ? [`showing the last ${lines(SHOWN_LOG_LINES)}, Copy and Save take all`]
      : []),
    ...(isCut ? ['older lines are not kept'] : [])
  ];
  const text = notes.length > 0 ? `${total} (${notes.join('; ')})` : total;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The colour classes a pod's name cycles through in merged logs (semantic tokens only). */
// Tier 3 tokens made for it: the semantic ones are too faint on a white background (amber) or say "failure" (red).
const COLOURS = ['text-log-1', 'text-log-2', 'text-log-3', 'text-log-4', 'text-log-5'] as const;

/** A stable colour for a name, so one pod keeps its colour as lines scroll. */
export function nameColour(name: string): (typeof COLOURS)[number] {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return COLOURS[hash % COLOURS.length];
}

/**
 * A merged log line is `<pod>  <text>` (the pod padded to the widest, then two spaces); a line of the tool itself
 * starts `[darang]`. Splits it, or says it has no pod.
 */
export function splitMergedLine(line: string): { who?: string; text: string } {
  if (line.startsWith('[darang]')) return { text: line };
  const at = line.indexOf('  ');
  if (at <= 0) return { text: line };
  return { who: line.slice(0, at), text: line.slice(at).replace(/^ +/, '') };
}

/** Lines that contain every word of the filter, case-insensitively. */
export function filterLines(all: string[], filter: string): string[] {
  const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return all;
  return all.filter(line => {
    const text = line.toLowerCase();
    return terms.every(t => text.includes(t));
  });
}

export interface LogHighlightSegment {
  text: string;
  match: boolean;
}

/** Escapes special regular expression characters so user terms match literally. */
export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Splits a log line into segments that matched the filter terms and segments that did not.
 * An empty filter or empty line highlights nothing. Multiple terms each match case-insensitively.
 */
export function splitHighlight(line: string, filter: string): LogHighlightSegment[] {
  if (!line) return [];
  const terms = Array.from(new Set(filter.trim().split(/\s+/).filter(Boolean)));
  if (terms.length === 0) return [{ text: line, match: false }];

  // Longer terms match first so they take precedence over sub-terms.
  const sorted = terms.sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(${sorted.map(escapeRegex).join('|')})`, 'gi');

  const parts: LogHighlightSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ text: line.slice(lastIndex, match.index), match: false });
    }
    parts.push({ text: match[0], match: true });
    lastIndex = match.index + match[0].length;
    if (match[0].length === 0) {
      pattern.lastIndex++;
    }
  }

  if (lastIndex < line.length) {
    parts.push({ text: line.slice(lastIndex), match: false });
  }

  return parts;
}
