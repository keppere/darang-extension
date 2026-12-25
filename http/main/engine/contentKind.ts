const TEXT_TYPE =
  /^(?:text\/|application\/(?:json|xml|javascript|ecmascript|x-javascript|x-www-form-urlencoded|graphql|yaml|x-yaml|toml|sql|x-ndjson|ndjson|jsonl|http)$|[^/]+\/[^;]*\+(?:json|xml|yaml)$)/;
const BINARY_TYPE = /^(?:image|audio|video|font)\/|^application\/(?:pdf|zip|gzip|wasm)$/;

export interface ContentKind {
  isText: boolean;
  isImage: boolean;
  /** For `TextDecoder`. */
  charset: string;
}

const isKnownCharset = (label: string): boolean => {
  try {
    return new TextDecoder(label).encoding !== '';
  } catch {
    // The only way to ask: the constructor throws on a name it does not know.
    return false;
  }
};

/** Whether a body is text, and in which encoding. `start` is its first bytes, asked when the type does not say. */
export function contentKindOf(contentType: string | undefined, start: Uint8Array): ContentKind {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  const label = /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType ?? '')?.[1];
  let charset = label && isKnownCharset(label) ? label.toLowerCase() : 'utf-8';
  if (start[0] === 0xff && start[1] === 0xfe) charset = 'utf-16le';
  else if (start[0] === 0xfe && start[1] === 0xff) charset = 'utf-16be';
  if (TEXT_TYPE.test(type)) return { isText: true, isImage: false, charset };
  if (BINARY_TYPE.test(type)) return { isText: false, isImage: type.startsWith('image/'), charset };
  const isText = charset.startsWith('utf-16') || !start.includes(0);
  return { isText, isImage: false, charset };
}
