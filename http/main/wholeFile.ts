import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { writeProblemText } from '@ext/http/shared/fileProblem';

const CHUNK_CHARS = 256 * 1024;

/** Reads a file the user picked. `limitName` says what a larger one is over, such as "20 MB import limit". */
export async function readWholeFile(
  path: string,
  maxBytes: number,
  limitName: string
): Promise<Buffer> {
  // Opening a pipe would otherwise wait for someone to write to it.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error('This is not a file that can be read.');
    const chunks: Buffer[] = [];
    let size = 0;
    // What it reads counts, not what the file said: a file can grow meanwhile.
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      const bytes = chunk as Buffer;
      size += bytes.length;
      if (size > maxBytes) throw new Error(`The file is larger than the ${limitName}.`);
      chunks.push(bytes);
    }
    return Buffer.concat(chunks);
  } finally {
    await file.close();
  }
}

/** Writes a file the user picked. The old one stays whole until the new one is. What went wrong is said in words. */
export async function writeWholeFile(path: string, parts: Iterable<string>): Promise<void> {
  try {
    await writeBeside(path, parts);
  } catch (err) {
    throw new Error(writeProblemText(err), { cause: err });
  }
}

async function writeBeside(path: string, parts: Iterable<string>): Promise<void> {
  const partial = `${path}.${randomUUID().slice(0, 8)}.part`;
  const file = await open(partial, 'wx');
  try {
    try {
      let chunk = '';
      for (const part of parts) {
        chunk += part;
        if (chunk.length < CHUNK_CHARS) continue;
        await file.writeFile(chunk);
        chunk = '';
      }
      await file.writeFile(chunk);
    } finally {
      await file.close();
    }
    await rename(partial, path);
  } catch (err) {
    // What went wrong first is what the user has to know.
    await rm(partial, { force: true }).catch(() => undefined);
    throw err;
  }
}
