/** So much space that it can push the rest of a script out of sight. */
const LONG_GAP = /[ \t\n]{60,}/g;

/**
 * Characters that draw nothing, or that make a line read in another order than it runs. In a script from someone else
 * they can hide what it does.
 */
const UNSEEN = /(?![ \t\n])[\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}]/gu;

const nameOf = (character: string): string =>
  `⟨U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}⟩`;

/** A script to be read before it is allowed: what cannot be seen is named. */
export const shownScript = (text: string): string =>
  text
    .replace(/\r\n/g, '\n')
    .replace(UNSEEN, nameOf)
    .replace(LONG_GAP, gap => ` ⟨${gap.length} blank characters⟩ `);
