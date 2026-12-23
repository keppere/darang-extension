const textEncoder = new TextEncoder();

/** Exact UTF-8 encoded byte length of a string, safe in both Node and browser environments. */
export function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}
