// ──────────────────────────────────────────────
// fileRecords.ts: reads a file in chunks and gives its records. One buffer is used again for every chunk, so the memory
// an import takes does not grow with the file.
// ──────────────────────────────────────────────

import { open } from 'node:fs/promises';
import {
  createRecordSplitter,
  TransferFileError,
  type FileRecord,
  type FileShape
} from '@ext/dialect-mongodb/shared/transfer/recordSplitter';
import { fileErrorText } from './fileErrors';

export const CHUNK_BYTES = 1024 * 1024;

export interface OpenFile {
  readonly totalBytes: number;
  /** The next bytes, none at the end of the file. They are valid until the next call. */
  read(): Promise<Uint8Array>;
  close(): Promise<void>;
}

export async function openFile(filePath: string): Promise<OpenFile> {
  const file = await open(filePath, 'r').catch((err: unknown) => {
    throw new TransferFileError(fileErrorText(err));
  });
  const stat = await file.stat();
  if (!stat.isFile()) {
    await file.close();
    throw new TransferFileError('This is not a file.');
  }
  const buffer = new Uint8Array(CHUNK_BYTES);
  return {
    totalBytes: stat.size,
    async read() {
      const { bytesRead } = await file.read(buffer, 0, CHUNK_BYTES);
      return buffer.subarray(0, bytesRead);
    },
    close: () => file.close()
  };
}

export interface RecordChunk {
  readonly records: readonly FileRecord[];
  readonly bytesRead: number;
  /** Why the file cannot be read further. It comes with the records before it, and nothing follows. */
  readonly failure?: TransferFileError;
}

/** The records of an open file, a chunk at a time, `head` first: what was already read of it. */
export async function* recordChunks(
  file: OpenFile,
  shape: FileShape,
  head?: Uint8Array
): AsyncGenerator<RecordChunk> {
  const splitter = createRecordSplitter(shape);
  let bytesRead = 0;
  let chunk = head ?? (await file.read());
  try {
    while (chunk.length > 0) {
      bytesRead += chunk.length;
      yield { records: splitter.push(chunk), bytesRead };
      chunk = await file.read();
    }
    yield { records: splitter.end(), bytesRead };
  } catch (err) {
    if (!(err instanceof TransferFileError)) throw err;
    yield { records: [], bytesRead, failure: err };
  }
}
