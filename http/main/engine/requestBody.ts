import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { errorCode, errorMessage } from '@shared/utils/errors';
import { baseNameOf } from '@ext/http/shared/fileGrants';
import type { BodyPiece } from '@ext/http/shared/requestBody';

export interface OpenedBody {
  /** In bytes, for `Content-Length`. */
  size: number;
  /** All of it, from the start each time: a redirect can ask for it again. */
  chunks(): AsyncGenerator<Buffer>;
}

/** Of the user's own file, not of the connection. */
export class FileError extends Error {}

function fileError(path: string, err: unknown): FileError {
  if (err instanceof FileError) return err;
  const reason = errorCode(err) === 'ENOENT' ? 'it is not there' : errorMessage(err);
  return new FileError(`The file "${baseNameOf(path)}" could not be read: ${reason}.`, {
    cause: err
  });
}

async function sizeOf(path: string): Promise<number> {
  let found: Awaited<ReturnType<typeof stat>>;
  try {
    found = await stat(path);
  } catch (err) {
    throw fileError(path, err);
  }
  if (!found.isFile()) throw fileError(path, new Error('it is not a file'));
  return found.size;
}

async function* fileChunks(path: string, size: number): AsyncGenerator<Buffer> {
  if (size === 0) return;
  let sent = 0;
  try {
    // Never more than was announced, also when the file grew.
    for await (const chunk of createReadStream(path, { end: size - 1 })) {
      sent += (chunk as Buffer).length;
      yield chunk as Buffer;
    }
  } catch (err) {
    throw fileError(path, err);
  }
  if (sent < size) throw fileError(path, new Error('it became shorter while it was sent'));
}

/** Measures a body before it is sent. */
export async function openBody(pieces: readonly BodyPiece[]): Promise<OpenedBody> {
  const sources = await Promise.all(
    pieces.map(async piece => {
      if (piece.kind === 'file') {
        const size = await sizeOf(piece.path);
        return { size, chunks: () => fileChunks(piece.path, size) };
      }
      const bytes = Buffer.from(piece.content.text);
      return {
        size: bytes.length,
        async *chunks() {
          if (bytes.length > 0) yield bytes;
        }
      };
    })
  );
  return {
    size: sources.reduce((total, { size }) => total + size, 0),
    async *chunks() {
      for (const source of sources) yield* source.chunks();
    }
  };
}
