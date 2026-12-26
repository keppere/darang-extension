/** Text that remembers which parts of it came from a secret. Spans are sorted and do not overlap. */
export interface MarkedText {
  text: string;
  secrets: readonly SecretSpan[];
}

/** `start` is inclusive, `end` exclusive, in UTF-16 units. `names` are the secrets the part was made from. */
export interface SecretSpan {
  start: number;
  end: number;
  names: readonly string[];
}

export const SECRET_MASK = '••••';

export function plainText(text: string): MarkedText {
  return { text, secrets: [] };
}

export function secretText(text: string, name: string): MarkedText {
  return withSpans(text, [{ start: 0, end: text.length, names: [name] }]);
}

/** `text` with these spans, in any order; the ones that overlap become one. */
export function withSpans(text: string, spans: readonly SecretSpan[]): MarkedText {
  const merged: SecretSpan[] = [];
  const sorted = spans.filter(span => span.end > span.start).sort((a, b) => a.start - b.start);
  for (const span of sorted) {
    const last = merged.at(-1);
    if (last && span.start < last.end) {
      merged[merged.length - 1] = {
        start: last.start,
        end: Math.max(last.end, span.end),
        names: [...new Set([...last.names, ...span.names])]
      };
    } else {
      merged.push(span);
    }
  }
  return { text, secrets: merged };
}

export function joinMarked(parts: readonly MarkedText[]): MarkedText {
  const secrets: SecretSpan[] = [];
  let length = 0;
  for (const part of parts) {
    for (const { start, end, names } of part.secrets) {
      secrets.push({ start: start + length, end: end + length, names });
    }
    length += part.text.length;
  }
  return { text: parts.map(part => part.text).join(''), secrets };
}

export interface MarkedSegment {
  text: string;
  /** Empty for text that is not secret. */
  names: readonly string[];
}

/** The text cut at the edges of its secrets. */
export function segmentsOf(marked: MarkedText): MarkedSegment[] {
  const segments: MarkedSegment[] = [];
  let position = 0;
  for (const { start, end, names } of marked.secrets) {
    if (start > position) segments.push({ text: marked.text.slice(position, start), names: [] });
    segments.push({ text: marked.text.slice(start, end), names });
    position = end;
  }
  if (position < marked.text.length) {
    segments.push({ text: marked.text.slice(position), names: [] });
  }
  return segments;
}

export function fromSegment({ text, names }: MarkedSegment): MarkedText {
  return names.length === 0
    ? plainText(text)
    : withSpans(text, [{ start: 0, end: text.length, names }]);
}

/** Applies an encoding that works character by character, keeping the marks on what it makes. */
export function encodeMarked(marked: MarkedText, encode: (text: string) => string): MarkedText {
  return joinMarked(
    segmentsOf(marked).map(({ text, names }) => fromSegment({ text: encode(text), names }))
  );
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Base64 of the UTF-8 text. Each group of four characters that holds a bit of a secret is marked whole. */
export function base64Marked(marked: MarkedText): MarkedText {
  const encoder = new TextEncoder();
  const spans: SecretSpan[] = [];
  let length = 0;
  for (const { text, names } of segmentsOf(marked)) {
    const end = length + encoder.encode(text).length;
    if (names.length > 0) {
      spans.push({ start: Math.floor(length / 3) * 4, end: Math.ceil(end / 3) * 4, names });
    }
    length = end;
  }
  return withSpans(bytesToBase64(encoder.encode(marked.text)), spans);
}

/** For a preview, history or a message. The mask has one length, so it says nothing about the secret's. */
export function maskMarked(marked: MarkedText): string {
  return segmentsOf(marked)
    .filter(
      ({ names }, index, all) =>
        names.length === 0 || index === 0 || all[index - 1].names.length === 0
    )
    .map(({ text, names }) => (names.length === 0 ? text : SECRET_MASK))
    .join('');
}

/** The secrets these texts were made from, each once. */
export function secretNamesIn(...texts: readonly MarkedText[]): string[] {
  return [...new Set(texts.flatMap(({ secrets }) => secrets.flatMap(({ names }) => names)))];
}
