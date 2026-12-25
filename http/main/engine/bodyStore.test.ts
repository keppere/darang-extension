import { chmod, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { plainText } from '@ext/http/shared/markedText';
import { BodyStore, type StoredBody } from './bodyStore';

const kindOf = (charset: string, size: number): StoredBody => ({
  isText: true,
  isImage: false,
  charset,
  size,
  findSecrets: plainText,
  longestSecret: 0
});

let folder: string;
let bodies: BodyStore;
const debug = vi.fn();
const onPartialFile = vi.fn();
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'darang-bodies-'));
  bodies = new BodyStore(folder, { debug }, onPartialFile);
});
afterEach(() => rm(folder, { recursive: true, force: true }));

async function written(options = {}): Promise<string> {
  const { replyId, writer } = await bodies.create(options);
  await writer.write(Buffer.from('some text'));
  await writer.close();
  return replyId;
}

it('keeps a body in memory whatever its encoding', async () => {
  const replyId = await written({ isInMemory: true });
  await bodies.keep(replyId, kindOf('shift_jis', 9));
  expect(Buffer.from(await bodies.readRaw(replyId)).toString()).toBe('some text');
  expect(await readdir(folder)).toEqual([]);
});

it('reads a whole text by the encoding it came in', async () => {
  const { replyId, writer } = await bodies.create();
  // "日本" in Shift JIS.
  await writer.write(Buffer.from([0x93, 0xfa, 0x96, 0x7b]));
  await writer.close();
  await bodies.keep(replyId, kindOf('shift_jis', 4));
  expect(await bodies.readWholeText(replyId)).toBe('日本');
});

it('leaves nothing of a body whose copy could not be made', async () => {
  const replyId = await written();
  await chmod(join(folder, `${replyId}.body`), 0o200);
  await expect(bodies.keep(replyId, kindOf('shift_jis', 9))).rejects.toThrow('EACCES');
  await bodies.discard([replyId]);
  expect(await readdir(folder)).toEqual([]);
});

it('counts the copy of a body in what the bodies take together', async () => {
  const large = 1.5 * 1024 ** 3;
  const first = await written();
  await bodies.keep(first, kindOf('utf-8', large));
  const second = await written();
  await bodies.keep(second, kindOf('utf-8', 1));
  expect(await readdir(folder)).toHaveLength(2);
  const third = await written();
  await bodies.keep(third, kindOf('shift_jis', 2 * 1024 ** 3 - large - 5));
  expect(await readdir(folder)).not.toContain(`${first}.body`);
});

it('removes what it can when one file cannot be removed', async () => {
  const stuck = await written();
  const other = await written();
  for (const id of [stuck, other]) await bodies.keep(id, kindOf('utf-8', 9));
  await rm(join(folder, `${stuck}.body`));
  await mkdir(join(folder, `${stuck}.body`));
  await bodies.discard([stuck, other]);
  expect(await readdir(folder)).toEqual([`${stuck}.body`]);
  expect(debug).toHaveBeenCalled();
});

it('does not fail over what is left of a stopped download', async () => {
  const { undo } = await bodies.createDownload(join(folder, 'file'));
  const [partial] = await readdir(folder);
  expect(onPartialFile.mock.lastCall).toEqual([join(folder, partial), false]);
  await rm(join(folder, partial));
  await mkdir(join(folder, partial));
  await undo();
  expect(debug).toHaveBeenCalled();
  expect(onPartialFile.mock.lastCall).toEqual([join(folder, partial), true]);
});

it('says in words why a file of the user cannot be written', async () => {
  const replyId = await written();
  await bodies.keep(replyId, kindOf('utf-8', 9));
  const target = join(folder, 'gone', 'file');
  await expect(bodies.copyTo(replyId, target)).rejects.toThrow(
    /^The folder it goes into is not there\.$/
  );
  await expect(bodies.createDownload(target)).rejects.toThrow(
    /^The file was not saved\. The folder it goes into is not there\.$/
  );
});
