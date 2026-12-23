import { describe, expect, it } from 'vitest';
import {
  notebookDocumentSyncPolicy,
  parseNotebookContentVersion,
  resolveDirtyNotebookConflict,
  shouldKeepLocalV2OverCloudV1,
  syncNotebookStoredTitle
} from './notebookSync';

const makeV2 = (title: string, text = 'x') =>
  JSON.stringify({
    version: 2,
    title,
    doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
    createdAt: '2026-11-26T00:00:00.000Z',
    updatedAt: '2026-11-26T01:00:00.000Z'
  });

describe('notebook shared sync helpers', () => {
  it('syncNotebookStoredTitle aligns v2 and v1 titles without converting v1 to v2', () => {
    const updatedV2 = syncNotebookStoredTitle(makeV2('Old'), 'New', '2026-11-27T00:00:00.000Z');
    expect(updatedV2).toBeDefined();
    expect(JSON.parse(updatedV2!)).toMatchObject({
      version: 2,
      title: 'New',
      updatedAt: '2026-11-27T00:00:00.000Z'
    });

    const v1 = JSON.stringify({ version: 1, metadata: { title: 'Old' }, cells: [] });
    const updatedV1 = syncNotebookStoredTitle(v1, 'New');
    expect(updatedV1).toBeDefined();
    expect(JSON.parse(updatedV1!)).toMatchObject({ version: 1, metadata: { title: 'New' } });
    expect(syncNotebookStoredTitle('{bad', 'New')).toBeUndefined();
  });

  it('distinguishes v1/v2 versions and protects newer v2 from older cloud v1', () => {
    expect(parseNotebookContentVersion(makeV2('A'))).toBe(2);
    expect(parseNotebookContentVersion(JSON.stringify({ cells: [] }))).toBe(1);
    expect(parseNotebookContentVersion('not-json')).toBe('other');

    expect(
      shouldKeepLocalV2OverCloudV1(
        makeV2('A'),
        '2026-11-26T05:00:00.000Z',
        JSON.stringify({ cells: [] }),
        '2026-11-26T04:00:00.000Z'
      )
    ).toBe(true);
    expect(notebookDocumentSyncPolicy.conflictAware).toBe(true);
    expect(notebookDocumentSyncPolicy.pushCleanStrategy).toBe('cas-with-base');
  });

  it('resolves dirty notebook conflicts using hashContent fallback', () => {
    expect(
      resolveDirtyNotebookConflict(
        {
          name: 'A',
          content: makeV2('A'),
          baseUpdatedAt: '2026-11-26T01:00:00.000Z',
          baseHash: 'h-base'
        },
        {
          name: 'A',
          content: makeV2('Remote', 'remote body'),
          updatedAt: '2026-11-26T02:00:00.000Z'
        },
        () => 'h-base'
      )
    ).toBe('push-local');

    expect(
      resolveDirtyNotebookConflict(
        {
          name: 'A',
          content: makeV2('A'),
          baseUpdatedAt: '2026-11-26T01:00:00.000Z',
          baseHash: 'h-base'
        },
        {
          name: 'B',
          content: makeV2('B'),
          updatedAt: '2026-11-26T02:00:00.000Z'
        },
        () => 'h-different'
      )
    ).toBe('create-conflict-copy');
  });
});
