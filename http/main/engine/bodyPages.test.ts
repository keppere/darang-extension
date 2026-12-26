import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rowsOf, type BodyMatch, type BodyPage } from '@ext/http/shared/bodyRows';
import { createSecretFinder } from '@ext/http/shared/secretFinder';
import { indexPages, searchPages } from './bodyPages';
import { longestSecretBytes, readMaskedPart, type TextFile } from './maskedPart';

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'darang-pages-'));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

const secrets = [{ name: 'token', value: 'hunter2-é' }];

async function bodyOf(bytes: Buffer, charset = 'utf-8'): Promise<TextFile> {
  const path = join(folder, 'body');
  await writeFile(path, bytes);
  return {
    path,
    size: bytes.length,
    charset,
    findSecrets: createSecretFinder(secrets),
    longestSecret: longestSecretBytes(secrets)
  };
}

async function pagesOf(body: TextFile): Promise<BodyPage[]> {
  const pages: BodyPage[] = [];
  let from: number | undefined = 0;
  while (from !== undefined) {
    const step = await indexPages(body, from);
    pages.push(...step.pages);
    from = step.next;
  }
  return pages;
}

const rowsIn = async (body: TextFile, page: BodyPage) =>
  rowsOf((await readMaskedPart(body, page.start, page.end - page.start)).text, page.isContinued);

async function matchesOf(body: TextFile, query: string): Promise<BodyMatch[]> {
  const matches: BodyMatch[] = [];
  let from: number | undefined = 0;
  while (from !== undefined) {
    const step = await searchPages(body, from, query);
    matches.push(...step.matches);
    from = step.next;
  }
  return matches;
}

describe('indexPages', () => {
  const lines = Array.from({ length: 9000 }, (_, i) => `line ${i} é ${'x'.repeat(i % 70)}`);

  it.each(['utf-8', 'utf-16le'] as const)(
    'gives every line of %s once, in pages',
    async charset => {
      const text = lines.join('\n');
      const body = await bodyOf(
        Buffer.from(text, charset === 'utf-8' ? 'utf8' : 'utf16le'),
        charset
      );
      const pages = await pagesOf(body);
      expect(pages.length).toBeGreaterThan(3);
      const shown: string[] = [];
      for (const page of pages) {
        const rows = await rowsIn(body, page);
        expect(rows).toHaveLength(page.rows);
        expect(page.isContinued).toBe(false);
        shown.push(...rows.map(row => row.text));
      }
      expect(shown).toEqual(lines);
      expect(pages.reduce((sum, page) => sum + page.lines, 0)).toBe(lines.length);
    }
  );

  it('cuts one endless line, and begins in the middle of a body too', async () => {
    const body = await bodyOf(Buffer.from(`${'é'.repeat(150_000)}\nend`));
    const pages = await pagesOf(body);
    expect(pages.map(page => page.isContinued)).toEqual([false, true, true, true, true]);
    expect(pages.map(page => page.lines)).toEqual([1, 0, 0, 0, 1]);
    let text = '';
    for (const page of pages) {
      const rows = await rowsIn(body, page);
      expect(rows).toHaveLength(page.rows);
      text += rows.map(row => row.text).join('');
    }
    expect(text).toBe(`${'é'.repeat(150_000)}end`);
    expect((await indexPages(body, pages[2].start)).pages).toEqual(pages.slice(2));
  });

  it('has nothing to show of an empty body', async () => {
    expect(await indexPages(await bodyOf(Buffer.alloc(0)), 0)).toEqual({
      pages: [],
      longestRow: 0
    });
  });
});

describe('searchPages', () => {
  it('finds a text in any case, also across the edge of a page and with characters of its own', async () => {
    const text = `${'a'.repeat(65_534)}NeEdle.*${'b'.repeat(70_000)}\nneedle.*`;
    const body = await bodyOf(Buffer.from(text));
    const pages = await pagesOf(body);
    const matches = await matchesOf(body, 'needle.*');
    expect(matches).toHaveLength(2);
    const [first] = matches;
    const rows = await rowsIn(
      body,
      pages.find(page => page.start === first.pageStart)!
    );
    expect(rows[first.row].text.slice(first.column)).toBe('Ne');
    expect(await matchesOf(body, 'needle?')).toEqual([]);
  });

  it('gives a text that is everywhere in steps', async () => {
    const body = await bodyOf(Buffer.from('ab\n'.repeat(100_000)));
    const { matches, next } = await searchPages(body, 0, 'a');
    expect(next).toBeDefined();
    expect(matches.length).toBeLessThan(30_000);
    expect(await matchesOf(body, 'a')).toHaveLength(100_000);
  });

  it('does not find a secret, only its mask', async () => {
    const body = await bodyOf(Buffer.from('{"token":"hunter2-é"}'));
    expect(await matchesOf(body, 'hunter2')).toEqual([]);
    expect(await matchesOf(body, '••••')).toMatchObject([{ row: 0, column: 10, length: 4 }]);
  });
});
