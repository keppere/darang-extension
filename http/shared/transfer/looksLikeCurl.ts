/** Apart from the formats, whose readers would come into the window with it. */
export const looksLikeCurl = (text: string): boolean => /^\s*curl(?:\.exe)?\s/i.test(text);
