import { chmod, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { writeWholeFile } from './wholeFile';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'darang-files-'));
});
afterEach(async () => {
  await chmod(folder, 0o700);
  await rm(folder, { recursive: true, force: true });
});

it('says in words why a file cannot be written', async () => {
  await expect(writeWholeFile(join(folder, 'gone', 'a.json'), ['{}'])).rejects.toThrow(
    /^The folder it goes into is not there\.$/
  );
  await chmod(folder, 0o500);
  await expect(writeWholeFile(join(folder, 'a.json'), ['{}'])).rejects.toThrow(
    /^You have no permission to write there\.$/
  );
  expect(await readdir(folder)).toEqual([]);
});
