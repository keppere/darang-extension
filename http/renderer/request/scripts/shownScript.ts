/**
 * Characters that draw nothing, or that make a line read in another order than it runs. In a script from someone else
 * they can hide what it does.
 */
const UNSEEN = /(?![\t\n])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

const nameOf = (character: string): string =>
  `⟨U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}⟩`;

/** A script to be read before it is allowed: what cannot be seen is named. */
export const shownScript = (text: string): string =>
  text.replace(/\r\n/g, '\n').replace(UNSEEN, nameOf);
