import { utf8ByteLength } from '@shared/utils/utf8Size';

/** Most systems end at 255 bytes, and what the file is written to first has a longer name. */
const MAX_NAME_BYTES = 200;

/**
 * A name to suggest for a file, out of what a server, a URL or a person calls it: no path, no hidden file, and no
 * character that shows it as something else.
 */
export function safeFileName(suggested: string, fallback: string): string {
  const name = suggested
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[/\\:*?"<>|]/g, '_')
    .replace(/^[\s.]+/, '')
    .replace(/(?<![\s.])[\s.]+$/, '');
  if (name === '') return fallback;
  if (utf8ByteLength(name) <= MAX_NAME_BYTES) return name;
  const extension = /\.[^.]{1,20}$/.exec(name)?.[0] ?? '';
  const stem = [...name.slice(0, name.length - extension.length)].slice(0, MAX_NAME_BYTES);
  while (utf8ByteLength(stem.join('') + extension) > MAX_NAME_BYTES) stem.pop();
  return stem.join('') + extension;
}
