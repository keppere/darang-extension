import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSecretFinder, maskSecrets } from '@ext/http/shared/secretFinder';
import { longestSecretBytes, readMaskedPart } from './maskedPart';

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'darang-parts-'));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

const secrets = [
  { name: 'token', value: 'hunter2-é' },
  { name: 'pin', value: '4242' }
];
const findSecrets = createSecretFinder(secrets);
const text = `a hunter2-é b "hunter2-\\u00e9" c hunter2-%C3%A9 €🔑 4242 ${btoa('4242')} end`;

async function readAll(bytes: Buffer, charset: string, length: number): Promise<string> {
  const path = join(folder, 'body');
  await writeFile(path, bytes);
  const body = {
    size: bytes.length,
    charset,
    isText: true,
    findSecrets,
    longestSecret: longestSecretBytes(secrets)
  };
  let shown = '';
  for (let start = 0; start < bytes.length;) {
    const part = await readMaskedPart(path, body, start, length);
    shown += part.text;
    start = part.end;
  }
  return shown;
}

describe('readMaskedPart', () => {
  it.each([1, 2, 3, 5, 7, 16, 64, 1000])(
    'gives the masked text in parts of %i bytes',
    async length => {
      expect(await readAll(Buffer.from(text), 'utf-8', length)).toBe(
        maskSecrets(text, findSecrets)
      );
    }
  );

  it.each([2, 6, 10, 1000])('does the same for UTF-16 in parts of %i bytes', async length => {
    expect(await readAll(Buffer.from(text, 'utf16le'), 'utf-16le', length)).toBe(
      maskSecrets(text, findSecrets)
    );
  });

  it('reads bytes that are not valid text without losing its place', async () => {
    const bytes = Buffer.concat([Buffer.from([0xff, 0xc3, 0x28]), Buffer.from(' hunter2-é ok')]);
    const whole = await readAll(bytes, 'utf-8', 1000);
    expect(whole).toContain('•••• ok');
    expect(await readAll(bytes, 'utf-8', 4)).toBe(whole);
  });
});
