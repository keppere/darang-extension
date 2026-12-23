import { describe, it, expect } from 'vitest';
import { migrateNotebookV1ToV2 } from '@ext/notebook/renderer/notebookMigration';
import { serializeNotebookV2 } from '@ext/notebook/shared/notebookDocument';
import type { LegacyNotebookDocumentV1 } from '@ext/notebook/shared/notebookTypes';
import {
  areNotebookSnapshotsEquivalent,
  resolveCleanNotebookPull,
  resolveDirtyNotebookConflict
} from '@ext/notebook/shared/notebookSync';

const v2 = (title: string, text: string, updatedAt = '2026-11-26T01:00:00.000Z'): string =>
  JSON.stringify({
    version: 2,
    title,
    doc: {
      type: 'doc',
      content: text
        ? [{ type: 'paragraph', content: [{ type: 'text', text }] }]
        : [{ type: 'paragraph' }]
    },
    createdAt: '2026-11-26T00:00:00.000Z',
    updatedAt
  });

const v1 = (cells: LegacyNotebookDocumentV1['cells'], title = 'Note'): string =>
  JSON.stringify({
    version: 1,
    metadata: { title, updatedAt: '2026-11-26T02:00:00.000Z' },
    cells
  });

describe('areNotebookSnapshotsEquivalent', () => {
  it('treats migrated v1 and original v1 with matching document names as equivalent', () => {
    const legacy: LegacyNotebookDocumentV1 = {
      version: 1,
      metadata: { title: 'Untitled Notebook' },
      cells: [
        { id: 'c1', type: 'markdown', source: '# Findings\n\nCheck **latency** and `cpu`.' },
        { id: 'c2', type: 'query', source: 'SELECT count(*) FROM events;' }
      ]
    };
    const migrated = migrateNotebookV1ToV2(legacy, {
      documentName: 'Latency Notes',
      now: '2026-11-26T01:00:00.000Z'
    });
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;

    expect(
      areNotebookSnapshotsEquivalent(
        { name: 'Latency Notes', content: serializeNotebookV2(migrated.doc) },
        { name: 'Latency Notes', content: JSON.stringify(legacy) }
      )
    ).toBe(true);
  });

  it('treats empty v2 and empty v1 notebooks with the same name as equivalent', () => {
    expect(
      areNotebookSnapshotsEquivalent(
        { name: 'Empty', content: v2('Empty', '') },
        { name: 'Empty', content: JSON.stringify({ cells: [] }) }
      )
    ).toBe(true);
    expect(
      areNotebookSnapshotsEquivalent(
        { name: 'Empty', content: v2('Empty', '') },
        { name: 'Empty', content: v1([{ id: 'c1', type: 'markdown', source: '   ' }], 'Empty') }
      )
    ).toBe(true);
  });

  it('returns false when v2 and v1 differ in content, formatting, or document name', () => {
    const legacy: LegacyNotebookDocumentV1 = {
      version: 1,
      cells: [{ id: 'c1', type: 'markdown', source: 'Hello world' }]
    };
    expect(
      areNotebookSnapshotsEquivalent(
        { name: 'Note', content: v2('Note', 'Hello v2 edits') },
        { name: 'Note', content: JSON.stringify(legacy) }
      )
    ).toBe(false);
    expect(
      areNotebookSnapshotsEquivalent(
        { name: 'Note Renamed', content: v2('Note Renamed', 'Hello world') },
        { name: 'Note', content: JSON.stringify(legacy) }
      )
    ).toBe(false);
    expect(
      areNotebookSnapshotsEquivalent(
        { name: 'Note', content: v2('Note', 'Hello world') },
        {
          name: 'Note',
          content: JSON.stringify({
            version: 1,
            cells: [{ id: 'c1', type: 'markdown', source: 'Hello **world**' }]
          })
        }
      )
    ).toBe(false);
  });

  it('treats migrated v1 and original v1 with matching document names as equivalent across rich Markdown', () => {
    const legacy: LegacyNotebookDocumentV1 = {
      version: 1,
      metadata: { title: 'Untitled Notebook' },
      cells: [
        {
          id: 'c1',
          type: 'markdown',
          source: [
            '# Findings',
            '',
            '> Quoted *note* with ~~old~~ [link](https://example.com)',
            '',
            '- [x] done item',
            '- [ ] open item',
            '',
            '---',
            '',
            '1. first',
            '2. second'
          ].join('\n')
        },
        { id: 'c2', type: 'sql', content: 'SELECT 1;' }
      ]
    };
    const migrated = migrateNotebookV1ToV2(legacy, {
      documentName: 'Rich Notes',
      now: '2026-11-26T01:00:00.000Z'
    });
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;

    expect(
      areNotebookSnapshotsEquivalent(
        { name: 'Rich Notes', content: serializeNotebookV2(migrated.doc) },
        { name: 'Rich Notes', content: JSON.stringify(legacy) }
      )
    ).toBe(true);
  });

  it('fails closed (not equivalent) when task checked state or list kind differs or HTML/table is present', () => {
    const legacyTask: LegacyNotebookDocumentV1 = {
      version: 1,
      cells: [{ id: 'c1', type: 'markdown', source: '- [x] done item' }]
    };
    const migratedTask = migrateNotebookV1ToV2(legacyTask, { documentName: 'Tasks' });
    expect(migratedTask.ok).toBe(true);
    if (!migratedTask.ok) return;

    expect(
      areNotebookSnapshotsEquivalent(
        { name: 'Tasks', content: serializeNotebookV2(migratedTask.doc) },
        {
          name: 'Tasks',
          content: JSON.stringify({
            version: 1,
            cells: [{ id: 'c1', type: 'markdown', source: '- [ ] done item' }]
          })
        }
      )
    ).toBe(false);

    const legacyHtml: LegacyNotebookDocumentV1 = {
      version: 1,
      cells: [{ id: 'c1', type: 'markdown', source: '<div>raw</div>' }]
    };
    const migratedHtml = migrateNotebookV1ToV2(legacyHtml, { documentName: 'Html' });
    expect(migratedHtml.ok).toBe(true);
    if (!migratedHtml.ok) return;

    expect(
      areNotebookSnapshotsEquivalent(
        { name: 'Html', content: serializeNotebookV2(migratedHtml.doc) },
        { name: 'Html', content: JSON.stringify(legacyHtml) }
      )
    ).toBe(false);
  });

  it('ignores v2 timestamps when comparing two v2 snapshots with the same name and doc', () => {
    expect(
      areNotebookSnapshotsEquivalent(
        { name: 'Same', content: v2('Same', 'Body', '2026-11-26T01:00:00.000Z') },
        { name: 'Same', content: v2('Same', 'Body', '2026-11-26T05:00:00.000Z') }
      )
    ).toBe(true);
  });

  it('treats null block colour attrs as equivalent to omitted attrs, while treating real colour and page differences as different', () => {
    const wrapDoc = (content: unknown[]) =>
      JSON.stringify({
        version: 2,
        title: 'Note',
        doc: { type: 'doc', content },
        createdAt: '2026-11-26T00:00:00.000Z',
        updatedAt: '2026-11-26T01:00:00.000Z'
      });

    // Null block attributes equal omitted attributes
    expect(
      areNotebookSnapshotsEquivalent(
        { name: 'Note', content: wrapDoc([{ type: 'paragraph' }]) },
        {
          name: 'Note',
          content: wrapDoc([
            { type: 'paragraph', attrs: { blockTextColor: null, blockBackground: null } }
          ])
        }
      )
    ).toBe(true);

    // A single empty paragraph with a colour is NOT an empty document
    expect(
      areNotebookSnapshotsEquivalent(
        { name: 'Note', content: wrapDoc([{ type: 'paragraph' }]) },
        {
          name: 'Note',
          content: wrapDoc([{ type: 'paragraph', attrs: { blockBackground: 'yellow' } }])
        }
      )
    ).toBe(false);
    expect(
      areNotebookSnapshotsEquivalent(
        {
          name: 'Note',
          content: wrapDoc([{ type: 'paragraph', attrs: { blockTextColor: 'blue' } }])
        },
        { name: 'Note', content: JSON.stringify({ cells: [] }) }
      )
    ).toBe(false);

    // Inline colour & highlight differences
    expect(
      areNotebookSnapshotsEquivalent(
        {
          name: 'Note',
          content: wrapDoc([
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'hi',
                  marks: [{ type: 'textColor', attrs: { color: 'red' } }]
                }
              ]
            }
          ])
        },
        {
          name: 'Note',
          content: wrapDoc([
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'hi',
                  marks: [{ type: 'textColor', attrs: { color: 'blue' } }]
                }
              ]
            }
          ])
        }
      )
    ).toBe(false);
    expect(
      areNotebookSnapshotsEquivalent(
        {
          name: 'Note',
          content: wrapDoc([
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'hi',
                  marks: [{ type: 'textHighlight', attrs: { color: 'yellow' } }]
                }
              ]
            }
          ])
        },
        {
          name: 'Note',
          content: wrapDoc([{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }])
        }
      )
    ).toBe(false);

    // Page block differences
    expect(
      areNotebookSnapshotsEquivalent(
        {
          name: 'Note',
          content: wrapDoc([{ type: 'pageBlock', attrs: { pageId: 'p1', title: 'A' } }])
        },
        {
          name: 'Note',
          content: wrapDoc([{ type: 'pageBlock', attrs: { pageId: 'p2', title: 'A' } }])
        }
      )
    ).toBe(false);
    expect(
      areNotebookSnapshotsEquivalent(
        {
          name: 'Note',
          content: wrapDoc([{ type: 'pageBlock', attrs: { pageId: 'p1', title: 'A' } }])
        },
        {
          name: 'Note',
          content: wrapDoc([{ type: 'pageBlock', attrs: { pageId: 'p1', title: 'A' } }])
        }
      )
    ).toBe(true);

    // Differently ordered marks & omitted default pageBlock.title do not cause false conflicts
    expect(
      areNotebookSnapshotsEquivalent(
        {
          name: 'Note',
          content: wrapDoc([
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'hi',
                  marks: [{ type: 'bold' }, { type: 'textColor', attrs: { color: 'red' } }]
                }
              ]
            },
            { type: 'pageBlock', attrs: { pageId: 'p1' } }
          ])
        },
        {
          name: 'Note',
          content: wrapDoc([
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'hi',
                  marks: [{ type: 'textColor', attrs: { color: 'red' } }, { type: 'bold' }]
                }
              ]
            },
            { type: 'pageBlock', attrs: { pageId: 'p1', title: 'Untitled' } }
          ])
        }
      )
    ).toBe(true);

    // Page link equivalence: omitted default title matches 'Untitled', distinct pageId or pageBlock vs pageLink differ
    expect(
      areNotebookSnapshotsEquivalent(
        {
          name: 'Note',
          content: wrapDoc([{ type: 'pageLink', attrs: { pageId: 'p1' } }])
        },
        {
          name: 'Note',
          content: wrapDoc([{ type: 'pageLink', attrs: { pageId: 'p1', title: 'Untitled' } }])
        }
      )
    ).toBe(true);
    expect(
      areNotebookSnapshotsEquivalent(
        {
          name: 'Note',
          content: wrapDoc([{ type: 'pageLink', attrs: { pageId: 'p1', title: 'A' } }])
        },
        {
          name: 'Note',
          content: wrapDoc([{ type: 'pageBlock', attrs: { pageId: 'p1', title: 'A' } }])
        }
      )
    ).toBe(false);
  });
});

describe('resolveCleanNotebookPull', () => {
  it('keeps local v2 when cloud v1 is older or equal', () => {
    expect(
      resolveCleanNotebookPull(
        {
          name: 'Note',
          content: v2('Note', 'Local v2'),
          updatedAt: '2026-11-26T05:00:00.000Z',
          baseUpdatedAt: '2026-11-26T01:00:00.000Z'
        },
        {
          name: 'Note',
          content: v1([{ id: 'c1', type: 'markdown', source: 'Old v1' }]),
          updatedAt: '2026-11-26T04:00:00.000Z'
        }
      )
    ).toBe('keep-local-v2');
  });

  it('requests a conflict copy before applying a newer cloud v1 over a non-equivalent clean local v2', () => {
    expect(
      resolveCleanNotebookPull(
        {
          name: 'Note',
          content: v2('Note', 'Local v2 edits'),
          updatedAt: '2026-11-26T01:00:00.000Z',
          baseUpdatedAt: '2026-11-26T01:00:00.000Z'
        },
        {
          name: 'Note',
          content: v1([{ id: 'c1', type: 'markdown', source: 'Newer old-app v1 save' }]),
          updatedAt: '2026-11-26T02:00:00.000Z'
        }
      )
    ).toBe('create-conflict-copy');
  });

  it('applies cloud v1 cleanly without a conflict copy when contents are equivalent', () => {
    expect(
      resolveCleanNotebookPull(
        {
          name: 'Note',
          content: v2('Note', 'Same body'),
          updatedAt: '2026-11-26T01:00:00.000Z',
          baseUpdatedAt: '2026-11-26T01:00:00.000Z'
        },
        {
          name: 'Note',
          content: v1([{ id: 'c1', type: 'markdown', source: 'Same body' }]),
          updatedAt: '2026-11-26T02:00:00.000Z'
        }
      )
    ).toBe('apply-cloud');
  });

  it('returns no-op on repeated cycles once local has already taken cloud v1', () => {
    const cloudV1 = v1([{ id: 'c1', type: 'markdown', source: 'Newer old-app v1 save' }]);
    expect(
      resolveCleanNotebookPull(
        {
          name: 'Note',
          content: cloudV1,
          updatedAt: '2026-11-26T02:00:00.000Z',
          baseUpdatedAt: '2026-11-26T02:00:00.000Z'
        },
        {
          name: 'Note',
          content: cloudV1,
          updatedAt: '2026-11-26T02:00:00.000Z'
        }
      )
    ).toBe('no-op');
  });
});

describe('resolveDirtyNotebookConflict equivalence', () => {
  it('returns clean-matches-cloud without conflict copy when dirty local v2 is equivalent to cloud v1', () => {
    expect(
      resolveDirtyNotebookConflict(
        {
          name: 'Note',
          content: v2('Note', 'Shared text'),
          baseUpdatedAt: '2026-11-26T01:00:00.000Z',
          baseHash: 'other-hash'
        },
        {
          name: 'Note',
          content: v1([{ id: 'c1', type: 'markdown', source: 'Shared text' }]),
          updatedAt: '2026-11-26T02:00:00.000Z'
        },
        _content => 'cloud-hash'
      )
    ).toBe('clean-matches-cloud');
  });
});
