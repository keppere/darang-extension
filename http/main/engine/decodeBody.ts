import { pipeline, type Transform } from 'node:stream';
import {
  createBrotliDecompress,
  createGunzip,
  createInflate,
  createInflateRaw,
  createZstdDecompress
} from 'node:zlib';

export const ACCEPTED_ENCODINGS = 'gzip, deflate, br, zstd';

type Chunks = AsyncIterable<Buffer>;

/** `source` through one decoder. Stopping early, or an error, closes both. */
async function* through(source: Chunks, decoder: Transform): Chunks {
  // A failure ends the loop, so the callback has nothing left to do.
  for await (const chunk of pipeline(source, decoder, () => {})) yield chunk;
}

/** `deflate` means zlib, but some servers send raw deflate: the first two bytes tell. */
async function* inflateEither(source: Chunks): Chunks {
  const iterator = source[Symbol.asyncIterator]();
  let start = Buffer.alloc(0);
  try {
    while (start.length < 2) {
      const next = await iterator.next();
      if (next.done) break;
      start = Buffer.concat([start, next.value]);
    }
    if (start.length === 0) return;
    // Method 8 with a window of at most 32 KB, and a checksum over both bytes.
    const isZlib = start.length >= 2 && (start[0] & 0x8f) === 8 && start.readUInt16BE(0) % 31 === 0;
    const all = async function* (): Chunks {
      yield start;
      yield* { [Symbol.asyncIterator]: () => iterator };
    };
    yield* through(all(), isZlib ? createInflate() : createInflateRaw());
  } finally {
    await iterator.return?.();
  }
}

function decoderFor(encoding: string): ((source: Chunks) => Chunks) | undefined {
  switch (encoding) {
    case 'gzip':
    case 'x-gzip':
      return source => through(source, createGunzip());
    case 'deflate':
      return inflateEither;
    case 'br':
      return source => through(source, createBrotliDecompress());
    case 'zstd':
      return source => through(source, createZstdDecompress());
    default:
      return undefined;
  }
}

/** Each encoding costs a decoder; no server needs more. */
const MAX_ENCODINGS = 5;

export interface DecodedBody {
  chunks: Chunks;
  /** An encoding we do not know: the body is as the server sent it, up to there. */
  unknownEncoding?: string;
}

/** Undoes `Content-Encoding`, which lists what was applied first to last. */
export function decodeBody(source: Chunks, contentEncoding: string | undefined): DecodedBody {
  const encodings = (contentEncoding ?? '')
    .split(',')
    .map(encoding => encoding.trim().toLowerCase())
    .filter(encoding => encoding !== '' && encoding !== 'identity');
  if (encodings.length > MAX_ENCODINGS) {
    return { chunks: source, unknownEncoding: encodings.join(', ') };
  }
  let chunks = source;
  for (const encoding of encodings.reverse()) {
    const decode = decoderFor(encoding);
    if (!decode) return { chunks, unknownEncoding: encoding };
    chunks = decode(chunks);
  }
  return { chunks };
}
