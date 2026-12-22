// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { NotebookDocumentV2 } from '@ext/notebook/shared/notebookTypes';
import {
  canonicalNotebookHash,
  createEmptyNotebookV2,
  serializeNotebookV2,
  validateNotebookJson
} from './notebookSerialization';

describe('validateNotebookJson', () => {
  it('migrates minimal v1 document {"cells":[]} into an empty v2 note', () => {
    const res = validateNotebookJson('{"cells":[]}', 'file', {
      fallbackTitle: 'My Note',
      now: '2026-11-26T10:00:00.000Z'
    });
    expect(res).toEqual({
      ok: true,
      migratedFromV1: true,
      doc: {
        version: 2,
        title: 'My Note',
        doc: { type: 'doc', content: [{ type: 'paragraph' }] },
        createdAt: '2026-11-26T10:00:00.000Z',
        updatedAt: '2026-11-26T10:00:00.000Z'
      }
    });
  });

  it('migrates both canonical v1 and legacy DB-menu v1 documents', () => {
    const canonical = {
      version: 1,
      metadata: { title: 'T', createdAt: 'a', updatedAt: 'b' },
      cells: [{ id: 'c1', type: 'markdown', source: '# hi' }]
    };
    const res1 = validateNotebookJson(JSON.stringify(canonical), 'cloud');
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.migratedFromV1).toBe(true);
      expect(res1.doc.version).toBe(2);
      expect(res1.doc.title).toBe('T');
    }

    const legacyDbMenu = {
      cells: [{ id: 'cell-1', type: 'sql', content: 'SELECT 1;' }],
      metadata: { defaultConnectionId: 'c1', defaultDatabase: 'db1' }
    };
    const res2 = validateNotebookJson(JSON.stringify(legacyDbMenu), 'cloud', {
      fallbackTitle: 'DB Note'
    });
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.migratedFromV1).toBe(true);
      expect(res2.doc.title).toBe('DB Note');
      expect(res2.doc.doc.content).toEqual([
        {
          type: 'codeBlock',
          attrs: { language: 'sql' },
          content: [{ type: 'text', text: 'SELECT 1;' }]
        }
      ]);
    }
  });

  it('accepts a valid v2 document directly and round-trips through serializeNotebookV2', () => {
    const v2: NotebookDocumentV2 = {
      version: 2,
      title: 'Latency Investigation',
      doc: {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Findings' }] },
          {
            type: 'codeBlock',
            attrs: { language: 'sql' },
            content: [{ type: 'text', text: 'SELECT count(*) FROM events;' }]
          }
        ]
      },
      createdAt: '2026-11-26T10:00:00.000Z',
      updatedAt: '2026-11-26T10:04:12.000Z'
    };
    const res = validateNotebookJson(serializeNotebookV2(v2), 'cloud');
    expect(res).toEqual({ ok: true, migratedFromV1: false, doc: v2 });
  });

  it('uses documentName as the single source of truth over stale JSON titles and v1 metadata.title', () => {
    const staleV2 = JSON.stringify({
      version: 2,
      title: 'Old Title',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }]
      },
      createdAt: '2026-11-26T10:00:00.000Z',
      updatedAt: '2026-11-26T10:00:00.000Z'
    });
    const resV2 = validateNotebookJson(staleV2, 'cloud', {
      documentName: 'Renamed Note (conflict 2026-11-26 12-00)',
      fallbackTitle: 'Fallback'
    });
    expect(resV2.ok).toBe(true);
    if (resV2.ok) {
      expect(resV2.doc.title).toBe('Renamed Note (conflict 2026-11-26 12-00)');
    }

    const v1 = JSON.stringify({
      version: 1,
      metadata: { title: 'Untitled Notebook' },
      cells: [{ id: 'c1', type: 'markdown', source: 'Hello' }]
    });
    const resV1 = validateNotebookJson(v1, 'cloud', {
      documentName: 'Quarterly Plan',
      fallbackTitle: 'Fallback'
    });
    expect(resV1.ok).toBe(true);
    if (resV1.ok) {
      expect(resV1.doc.title).toBe('Quarterly Plan');
    }

    // Without documentName (local .dnb files), embedded JSON title wins over fallbackTitle
    const resFile = validateNotebookJson(staleV2, 'file', { fallbackTitle: 'a.dnb' });
    expect(resFile.ok).toBe(true);
    if (resFile.ok) {
      expect(resFile.doc.title).toBe('Old Title');
    }
  });

  it.each([
    ['not json', 'file', 'The file is not valid JSON'],
    ['not json', 'cloud', 'The cloud document is not valid JSON'],
    ['', 'file', 'The file is not valid JSON'],
    ['null', 'file', 'The notebook file is not a valid notebook object'],
    ['[]', 'cloud', 'The cloud notebook is not a valid notebook object'],
    ['"text"', 'file', 'The notebook file is not a valid notebook object'],
    ['{}', 'file', 'The notebook file has no cell list'],
    ['{"metadata":{"title":"T"}}', 'cloud', 'The cloud notebook has no cell list'],
    ['{"cells":"x"}', 'file', 'The notebook file has no cell list'],
    ['{"cells":{}}', 'cloud', 'The cloud notebook has no cell list'],
    ['{"cells":[null]}', 'file', 'The notebook file contains an invalid cell entry'],
    ['{"cells":[[]]}', 'cloud', 'The cloud notebook contains an invalid cell entry']
  ] as const)('rejects %s from %s', (raw, source, error) => {
    expect(validateNotebookJson(raw, source)).toEqual({ ok: false, error });
  });

  it('fails closed on unsupported versions and corrupt v2 payloads', () => {
    expect(
      validateNotebookJson('{"version":3,"doc":{"type":"doc","content":[]}}', 'cloud').ok
    ).toBe(false);
    expect(validateNotebookJson('{"version":0,"cells":[]}', 'file').ok).toBe(false);
    expect(validateNotebookJson('{"version":2,"title":"X"}', 'cloud').ok).toBe(false);
    expect(
      validateNotebookJson('{"version":2,"title":"X","doc":{"type":"doc","content":"bad"}}', 'file')
        .ok
    ).toBe(false);
    expect(
      validateNotebookJson(
        '{"version":2,"title":"X","doc":{"type":"doc","content":[{"type":"unknownNode"}]}}',
        'file'
      ).ok
    ).toBe(false);
    expect(
      validateNotebookJson('{"version":1,"cells":[{"type":"unknown","source":"hi"}]}', 'file').ok
    ).toBe(false);
    expect(validateNotebookJson('{"version":1,"cells":[{"type":"markdown"}]}', 'cloud').ok).toBe(
      false
    );
  });
});

describe('canonicalNotebookHash', () => {
  it('ignores createdAt and updatedAt and normalizes empty attrs/marks/content', () => {
    const a = createEmptyNotebookV2('Note', '2026-01-01T00:00:00.000Z');
    const b: NotebookDocumentV2 = {
      version: 2,
      title: 'Note',
      doc: { type: 'doc', content: [{ type: 'paragraph', attrs: {}, content: [] }] },
      createdAt: '2026-11-26T00:00:00.000Z',
      updatedAt: '2026-11-26T12:00:00.000Z'
    };
    expect(canonicalNotebookHash(a)).toBe(canonicalNotebookHash(b));
  });

  it('changes when title or doc content changes', () => {
    const a = createEmptyNotebookV2('Note A');
    const b = createEmptyNotebookV2('Note B');
    const c: NotebookDocumentV2 = {
      ...a,
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'edited' }] }]
      }
    };
    expect(canonicalNotebookHash(a)).not.toBe(canonicalNotebookHash(b));
    expect(canonicalNotebookHash(a)).not.toBe(canonicalNotebookHash(c));
  });

  it('ignores null block colour attrs while distinguishing real block colours, text colours, and page blocks', () => {
    const plain = createEmptyNotebookV2('Note');
    const nullBlockAttrs: NotebookDocumentV2 = {
      ...plain,
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', attrs: { blockTextColor: null, blockBackground: null } }]
      }
    };
    expect(canonicalNotebookHash(plain)).toBe(canonicalNotebookHash(nullBlockAttrs));

    const coloredBlock: NotebookDocumentV2 = {
      ...plain,
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', attrs: { blockBackground: 'yellow' } }]
      }
    };
    expect(canonicalNotebookHash(plain)).not.toBe(canonicalNotebookHash(coloredBlock));
  });

  it('normalizes mark ordering and omitted pageBlock.title defaults while keeping plain notes byte-identical', () => {
    const a: NotebookDocumentV2 = {
      version: 2,
      title: 'Marks & Pages',
      doc: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'styled',
                marks: [{ type: 'bold' }, { type: 'textColor', attrs: { color: 'red' } }]
              }
            ]
          },
          { type: 'pageBlock', attrs: { pageId: 'p1' } }
        ]
      },
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    };
    const b: NotebookDocumentV2 = {
      ...a,
      doc: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'styled',
                marks: [{ type: 'textColor', attrs: { color: 'red' } }, { type: 'bold' }]
              }
            ]
          },
          { type: 'pageBlock', attrs: { pageId: 'p1', title: 'Untitled' } }
        ]
      }
    };
    expect(canonicalNotebookHash(a)).toBe(canonicalNotebookHash(b));

    // Existing plain note without any new features keeps byte-identical serialized JSON and stable hash.
    const plainRaw = JSON.stringify({
      version: 2,
      title: 'Legacy Plain',
      doc: {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Intro' }] },
          {
            type: 'orderedList',
            content: [
              {
                type: 'listItem',
                content: [
                  {
                    type: 'paragraph',
                    content: [
                      {
                        type: 'text',
                        text: 'click',
                        marks: [{ type: 'link', attrs: { href: 'https://example.com' } }]
                      }
                    ]
                  }
                ]
              }
            ]
          }
        ]
      },
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z'
    });
    const validated = validateNotebookJson(plainRaw, 'cloud');
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(serializeNotebookV2(validated.doc)).toBe(plainRaw);
    expect(canonicalNotebookHash(validated.doc)).toBe(
      canonicalNotebookHash(JSON.parse(plainRaw) as NotebookDocumentV2)
    );
  });

  it('fails closed on unknown colour ids, block colours on table/hr, and invalid pageBlock attrs', () => {
    const badDocs = [
      {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'x',
                marks: [{ type: 'textColor', attrs: { color: '#ff0000' } }]
              }
            ]
          }
        ]
      },
      {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'x', marks: [{ type: 'textColor' }] }]
          }
        ]
      },
      {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'x',
                marks: [{ type: 'textHighlight', attrs: { color: 'cyan' } }]
              }
            ]
          }
        ]
      },
      {
        type: 'doc',
        content: [{ type: 'paragraph', attrs: { blockTextColor: 'magenta' } }]
      },
      {
        type: 'doc',
        content: [{ type: 'paragraph', attrs: { blockBackground: '#123456' } }]
      },
      {
        type: 'doc',
        content: [{ type: 'horizontalRule', attrs: { blockBackground: 'yellow' } }]
      },
      {
        type: 'doc',
        content: [
          {
            type: 'table',
            attrs: { blockTextColor: 'blue' },
            content: [
              {
                type: 'tableRow',
                content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }]
              }
            ]
          }
        ]
      },
      {
        type: 'doc',
        content: [{ type: 'pageBlock', attrs: { pageId: '', title: 'Empty' } }]
      },
      {
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [{ type: 'pageBlock', attrs: { pageId: 'nested', title: 'Illegal' } }]
                  }
                ]
              }
            ]
          }
        ]
      }
    ];

    for (const doc of badDocs) {
      const raw = JSON.stringify({ version: 2, title: 'Bad', doc });
      expect(validateNotebookJson(raw, 'cloud').ok, raw).toBe(false);
    }
  });
});
