import { describe, expect, it } from 'vitest';
import type { RedisBytes } from './redisKeys';
import {
  EMPTY_SEGMENT_LABEL,
  appendKeysToTree,
  buildKeyTree,
  createKeyTree,
  flattenKeyTree
} from './redisKeyTree';

function utf8(text: string): RedisBytes {
  return { bytes: Buffer.from(text, 'utf8').toString('base64'), display: text, isUtf8: true };
}

describe('redisKeyTree', () => {
  it('groups nested keys by default delimiter with sorted folders and accurate counts', () => {
    const tree = buildKeyTree([
      utf8('zebra:1'),
      utf8('app:users:1'),
      utf8('app:users:2'),
      utf8('app:sessions:a'),
      utf8('standalone')
    ]);

    const collapsed = flattenKeyTree(tree, new Set());
    expect(
      collapsed.map(r => (r.kind === 'folder' ? `${r.name}(${r.keyCount})` : `leaf:${r.name}`))
    ).toEqual(['app(3)', 'zebra(1)', 'leaf:standalone']);

    const appFolder = collapsed[0];
    expect(appFolder.kind).toBe('folder');
    if (appFolder.kind !== 'folder') return;

    const expandedApp = flattenKeyTree(tree, new Set([appFolder.path]));
    expect(
      expandedApp.map(r =>
        r.kind === 'folder' ? `${'  '.repeat(r.depth)}${r.name}(${r.keyCount})` : `leaf:${r.name}`
      )
    ).toEqual(['app(3)', '  sessions(1)', '  users(2)', 'zebra(1)', 'leaf:standalone']);
  });

  it('keeps empty segments as (empty) folders and keeps literal (empty) separate', () => {
    const tree = buildKeyTree([utf8('a::b'), utf8(':leading'), utf8('a:(empty):c'), utf8('a:')]);
    const rootRows = flattenKeyTree(tree, new Set());
    expect(rootRows.map(r => (r.kind === 'folder' ? r.name : r.name))).toEqual([
      EMPTY_SEGMENT_LABEL,
      'a'
    ]);
    const emptyRoot = rootRows[0];
    const aFolder = rootRows[1];
    expect(emptyRoot.kind === 'folder' && emptyRoot.isEmptySegment).toBe(true);
    expect(aFolder.kind === 'folder' && !aFolder.isEmptySegment).toBe(true);
    if (emptyRoot.kind !== 'folder' || aFolder.kind !== 'folder') return;

    const expanded = flattenKeyTree(tree, new Set([emptyRoot.path, aFolder.path]));
    const aChildren = expanded.filter(r => r.depth === 1);
    expect(
      aChildren.map(r => (r.kind === 'folder' ? `${r.name}:${r.isEmptySegment}` : `leaf:${r.name}`))
    ).toEqual(['leaf:leading', '(empty):true', '(empty):false', `leaf:${EMPTY_SEGMENT_LABEL}`]);
  });

  it('supports custom delimiters and incremental appends', () => {
    const tree = createKeyTree('/');
    appendKeysToTree(tree, [utf8('api/v1/users'), utf8('api/v1/orders')]);
    appendKeysToTree(tree, [utf8('api/v2/health')]);
    expect(tree.totalKeys).toBe(3);

    const top = flattenKeyTree(tree, new Set());
    expect(top).toHaveLength(1);
    expect(top[0]).toMatchObject({ kind: 'folder', name: 'api', keyCount: 3 });
  });

  it('keeps binary keys and duplicate display names as separate leaves addressed by bytes', () => {
    const binA: RedisBytes = {
      bytes: Buffer.from([0x6b, 0xff]).toString('base64'),
      display: 'k\\xff',
      isUtf8: false
    };
    const literal: RedisBytes = {
      bytes: Buffer.from('k\\xff', 'utf8').toString('base64'),
      display: 'k\\xff',
      isUtf8: true
    };
    const tree = buildKeyTree([binA, literal]);
    const rows = flattenKeyTree(tree, new Set());
    expect(rows).toHaveLength(2);
    expect(rows.map(r => (r.kind === 'key' ? r.key.bytes : ''))).toEqual([
      binA.bytes,
      literal.bytes
    ]);
    expect(rows.map(r => (r.kind === 'key' ? r.key.isUtf8 : null))).toEqual([false, true]);
  });

  it('keeps a folder and a leaf with the same name side by side', () => {
    const tree = buildKeyTree([utf8('user'), utf8('user:1')]);
    const rows = flattenKeyTree(tree, new Set());
    expect(rows.map(r => `${r.kind}:${r.name}`)).toEqual(['folder:user', 'key:user']);
  });

  it('handles 10 000 keys quickly', () => {
    const keys: RedisBytes[] = [];
    for (let i = 0; i < 10_000; i++) {
      keys.push(utf8(`ns${i % 10}:group${Math.floor(i / 10) % 50}:item:${i}`));
    }
    const start = performance.now();
    const tree = buildKeyTree(keys);
    const expanded = new Set(
      flattenKeyTree(tree, new Set())
        .filter(r => r.kind === 'folder')
        .map(r => r.path)
    );
    const rows = flattenKeyTree(tree, expanded);
    const elapsedMs = performance.now() - start;

    expect(tree.totalKeys).toBe(10_000);
    expect(rows.length).toBeGreaterThan(100);
    expect(elapsedMs).toBeLessThan(200);
  });
});
