import { describe, expect, it, vi } from 'vitest';
import { alignClusterCursor, scanPage, type ScanNodeReply } from './redisScan';

const keys = (...names: string[]) => names.map(name => Buffer.from(name));

/** A fake server: `pages[cursor]` is what SCAN at that cursor returns. */
function server(pages: Record<string, ScanNodeReply>) {
  return vi.fn(async (_node: string, cursor: string) => pages[cursor]);
}

describe('scanPage', () => {
  it('collects keys over several SCAN calls until the server says 0, and dedupes within the page', async () => {
    const scan = server({
      '0': { cursor: '17', keys: keys('a', 'b') },
      '17': { cursor: '0', keys: keys('b', 'c') }
    });

    const page = await scanPage({ nodes: ['n'], scan, signal: new AbortController().signal });

    expect(page.keys.map(k => k.display)).toEqual(['a', 'b', 'c']);
    expect(page).toMatchObject({ done: true, cursor: {}, scanCalls: 2 });
  });

  it('returns at the key target with the cursor to go on from, and resumes from it', async () => {
    const scan = server({
      '0': { cursor: '5', keys: keys('a', 'b', 'c') },
      '5': { cursor: '0', keys: keys('d') }
    });
    const signal = new AbortController().signal;

    const first = await scanPage({ nodes: ['n'], scan, signal, pageKeys: 2 });
    expect(first).toMatchObject({ done: false, cursor: { n: '5' } });

    const second = await scanPage({ nodes: ['n'], scan, signal, cursor: first.cursor });
    expect(second.keys.map(k => k.display)).toEqual(['d']);
    expect(second.done).toBe(true);
  });

  it('does not stop early on empty SCAN replies of a sparse MATCH', async () => {
    let calls = 0;
    const scan = vi.fn(async (): Promise<ScanNodeReply> => {
      calls++;
      return calls < 50 ? { cursor: String(calls), keys: [] } : { cursor: '0', keys: keys('hit') };
    });

    const page = await scanPage({ nodes: ['n'], scan, signal: new AbortController().signal });

    expect(page.keys.map(k => k.display)).toEqual(['hit']);
    expect(page.scanCalls).toBe(50);
    expect(page.done).toBe(true);
  });

  it('does not spin: past its time budget an empty page returns with its cursor', async () => {
    let clock = 0;
    const scan = vi.fn(async (_node: string, cursor: string): Promise<ScanNodeReply> => {
      clock += 60;
      return { cursor: String(Number(cursor) + 1), keys: [] };
    });

    const page = await scanPage({
      nodes: ['n'],
      scan,
      budgetMs: 200,
      signal: new AbortController().signal,
      now: () => clock
    });

    expect(page).toEqual({ keys: [], cursor: { n: '4' }, done: false, scanCalls: 4 });
  });

  it('stops between calls once its signal is aborted', async () => {
    const controller = new AbortController();
    const scan = vi.fn(async (_node: string, cursor: string): Promise<ScanNodeReply> => {
      if (cursor === '2') controller.abort();
      return { cursor: String(Number(cursor) + 1), keys: [] };
    });

    const page = await scanPage({
      nodes: ['n'],
      scan,
      signal: controller.signal,
      budgetMs: 60_000
    });

    expect(scan).toHaveBeenCalledTimes(3);
    expect(page.done).toBe(false);
  });

  it('checks the key target after each node, so later nodes are not scanned past it', async () => {
    const scan = vi.fn(async (node: string): Promise<ScanNodeReply> => ({
      cursor: '7',
      keys: keys(`${node}-1`, `${node}-2`)
    }));

    const page = await scanPage({
      nodes: ['a', 'b', 'c'],
      scan,
      pageKeys: 2,
      signal: new AbortController().signal
    });

    expect(scan.mock.calls.map(([node]) => node)).toEqual(['a']);
    expect(page.cursor).toEqual({ a: '7', b: '0', c: '0' });
  });

  it('dedupes within a page past any cap (a page larger than the load limit)', async () => {
    const many = Array.from({ length: 12_000 }, (_, i) => `k${i}`);
    const scan = server({
      '0': { cursor: '1', keys: keys(...many) },
      '1': { cursor: '0', keys: keys(...many) }
    });

    const page = await scanPage({
      nodes: ['n'],
      scan,
      pageKeys: 50_000,
      signal: new AbortController().signal
    });

    expect(page.keys).toHaveLength(12_000);
  });

  it('scans every node with a cursor left, and treats a node missing from the cursor as finished', async () => {
    const scan = vi.fn(async (node: string): Promise<ScanNodeReply> => ({
      cursor: '0',
      keys: keys(`${node}-key`)
    }));

    const page = await scanPage({
      nodes: ['a', 'b', 'c'],
      cursor: { a: '9', c: '3' },
      scan,
      signal: new AbortController().signal
    });

    expect(scan.mock.calls).toEqual([
      ['a', '9'],
      ['c', '3']
    ]);
    expect(page.keys.map(k => k.display)).toEqual(['a-key', 'c-key']);
  });
});

describe('alignClusterCursor', () => {
  const nodes = ['0@a:7000', '5461@b:7001', '10923@c:7002'];

  it('keeps cursors of masters that did not change and drops finished shards', () => {
    expect(alignClusterCursor(nodes, { '0@a:7000': '12', '10923@c:7002': '0' })).toEqual({
      cursor: { '0@a:7000': '12', '10923@c:7002': '0' },
      restarted: []
    });
    expect(alignClusterCursor(nodes, undefined)).toEqual({ cursor: undefined, restarted: [] });
  });

  it('restarts a shard whose master moved (same first slot, new address)', () => {
    expect(
      alignClusterCursor(['0@d:7003', '5461@b:7001', '10923@c:7002'], {
        '0@a:7000': '12',
        '5461@b:7001': '40'
      })
    ).toEqual({ cursor: { '0@d:7003': '0', '5461@b:7001': '40' }, restarted: ['0@d:7003'] });
  });
});
