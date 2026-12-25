import { utf8ByteLength } from '@shared/utils/utf8Size';
import { safeFileName } from '@ext/http/shared/fileName';

export const FILE_EXTENSION = '.yaml';
/** The file at the top, and the one in each folder of the collection. */
export const COLLECTION_FILE = 'collection.yaml';
export const FOLDER_FILE = 'folder.yaml';

/** Short, because Windows limits the whole path and folders are in folders. */
const MAX_STEM_BYTES = 80;

/** Names Windows gives to devices, whatever comes after a dot, and the two this layout uses itself. */
const RESERVED =
  /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]|collection|folder)(?:\.|$)/i;

/** Equal for two names that some system takes for the same: it ignores letter case, or stores another Unicode form. */
export const nameKey = (name: string): string =>
  name.normalize('NFKC').toUpperCase().toLowerCase().normalize('NFKC');

/** The name of an item as a file or directory name, without an extension, that every system accepts. */
export function fileStem(name: string): string {
  // `~` is in the short names Windows makes up, and `git~1` is one of them.
  const plain = name.normalize('NFC').replace(/[~\p{Cs}\p{Zl}\p{Zp}]/gu, '_');
  const characters = [...safeFileName(plain, 'untitled')];
  while (utf8ByteLength(characters.join('')) > MAX_STEM_BYTES) characters.pop();
  const stem = characters.join('').replace(/(?<![\s.])[\s.]+$/, '');
  return RESERVED.test(stem) ? `_${stem}` : stem;
}

/** The first of `stem`, `stem-2`, `stem-3`… that is free. */
export function freeFileName(
  stem: string,
  extension: string,
  isFree: (name: string) => boolean
): string {
  let name = stem + extension;
  for (let suffix = 2; !isFree(name); suffix++) name = `${stem}-${suffix}${extension}`;
  return name;
}

export const isReadme = (name: string): boolean => /^readme(?:\.|$)/i.test(name);
