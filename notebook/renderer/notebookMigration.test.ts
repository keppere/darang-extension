// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type {
  LegacyNotebookDocumentV1,
  NotebookDocumentV2
} from '@ext/notebook/shared/notebookTypes';
import {
  parseNotebookMarkdown,
  serializeNotebookMarkdown
} from '@ext/notebook/renderer/notebookSchema';
import { migrateNotebookV1ToV2, verifyTextPreserved } from './notebookMigration';
import { validateNotebookJson } from './notebookSerialization';

describe('migrateNotebookV1ToV2', () => {
  it('migrates canonical v1 documents (metadata.title, source, query & markdown cells) and drops DB/output state', () => {
    const v1 = {
      version: 1 as const,
      metadata: {
        title: 'Latency Investigation',
        defaultConnectionId: 'conn-1',
        defaultDatabase: 'analytics',
        parameterValues: { p: { type: 'string', value: 'x' } },
        createdAt: '2026-11-20T10:00:00.000Z',
        updatedAt: '2026-11-21T12:00:00.000Z'
      },
      cells: [
        { id: 'c1', type: 'markdown', source: '# Findings\n\nChecked **p99** latency.' },
        {
          id: 'c2',
          type: 'query',
          source: 'SELECT count(*) FROM events WHERE day = :day;',
          connectionId: 'conn-2',
          database: 'prod',
          output: { rows: [{ count: 42 }], fields: [], executionTimeMs: 12 },
          executionCount: 3,
          isRunning: true
        }
      ]
    } as unknown as LegacyNotebookDocumentV1;

    const result = migrateNotebookV1ToV2(v1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.doc.version).toBe(2);
    expect(result.doc.title).toBe('Latency Investigation');
    expect(result.doc.createdAt).toBe('2026-11-20T10:00:00.000Z');
    expect(result.doc.updatedAt).toBe('2026-11-21T12:00:00.000Z');
    expect(result.doc.doc.type).toBe('doc');
    expect(result.doc.doc.content).toEqual([
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Findings' }] },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Checked ' },
          { type: 'text', text: 'p99', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' latency.' }
        ]
      },
      {
        type: 'codeBlock',
        attrs: { language: 'sql' },
        content: [{ type: 'text', text: 'SELECT count(*) FROM events WHERE day = :day;' }]
      }
    ]);
  });

  it('migrates legacy DB-menu v1 documents (no version, no metadata.title, type "sql", content)', () => {
    const legacyV1 = {
      cells: [
        { id: 'cell-1', type: 'sql', content: 'SELECT * FROM users;\n-- comment' },
        { id: 'cell-2', type: 'sql', content: '' }
      ],
      metadata: { defaultConnectionId: 'conn-1', defaultDatabase: 'app' }
    } as unknown as LegacyNotebookDocumentV1;

    const result = migrateNotebookV1ToV2(legacyV1, {
      fallbackTitle: 'Cloud Note Name',
      now: '2026-11-26T00:00:00.000Z'
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.doc).toEqual({
      version: 2,
      title: 'Cloud Note Name',
      createdAt: '2026-11-26T00:00:00.000Z',
      updatedAt: '2026-11-26T00:00:00.000Z',
      doc: {
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language: 'sql' },
            content: [{ type: 'text', text: 'SELECT * FROM users;\n-- comment' }]
          },
          {
            type: 'codeBlock',
            attrs: { language: 'sql' }
          }
        ]
      }
    });
  });

  it('resolves title from metadata.title -> title -> fallbackTitle -> Untitled Notebook', () => {
    const fromTopTitle = migrateNotebookV1ToV2(
      { title: 'Top Title', cells: [] },
      { fallbackTitle: 'Fallback' }
    );
    expect(fromTopTitle.ok && fromTopTitle.doc.title).toBe('Top Title');

    const fromDefault = migrateNotebookV1ToV2({ cells: [] });
    expect(fromDefault.ok && fromDefault.doc.title).toBe('Untitled Notebook');
  });

  it('opens empty cells or empty markdown as an empty v2 note', () => {
    const emptyCells = migrateNotebookV1ToV2({ version: 1, cells: [] });
    expect(emptyCells.ok).toBe(true);
    if (emptyCells.ok) {
      expect(emptyCells.doc.doc).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
    }

    const blankMd = migrateNotebookV1ToV2({
      version: 1,
      cells: [{ id: '1', type: 'markdown', source: '   \n  ' }]
    });
    expect(blankMd.ok).toBe(true);
    if (blankMd.ok) {
      expect(blankMd.doc.doc).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
    }
  });

  it('preserves raw HTML verbatim as literal text (never parsed by DOMParser or dropped)', () => {
    const md = [
      '<div>block html</div>',
      '',
      '<script>alert("xss")</script>',
      '',
      'Inline <span>tag</span> and <!-- comment --> here.'
    ].join('\n');

    const result = migrateNotebookV1ToV2({
      version: 1,
      cells: [{ id: 'h1', type: 'markdown', source: md }]
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const serialized = JSON.stringify(result.doc.doc);
    expect(serialized).toContain('<div>block html</div>');
    expect(serialized).toContain('<script>alert(\\"xss\\")</script>');
    expect(serialized).toContain('<span>');
    expect(serialized).toContain('</span>');
    expect(serialized).toContain('<!-- comment -->');
  });

  it('preserves footnotes and reference link definitions', () => {
    const md = [
      'Statement with footnote[^1] and [reference link][docs].',
      '',
      '[^1]: Footnote explanation here.',
      '',
      '[docs]: https://example.com/docs "Documentation"'
    ].join('\n');

    const result = migrateNotebookV1ToV2({
      version: 1,
      cells: [{ id: 'f1', type: 'markdown', source: md }]
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const json = JSON.stringify(result.doc.doc);
    expect(json).toContain('[^1]');
    expect(json).toContain('[^1]: Footnote explanation here.');
    expect(json).toContain('[docs]:');
    expect(json).toContain('https://example.com/docs');
    expect(json).toContain('Documentation');
  });

  it('keeps http/https images and converts disallowed image/link URIs to literal text', () => {
    const md = [
      '![Chart](https://example.com/chart.png "Daily")',
      '',
      'Inline ![Icon](https://example.com/icon.png) text',
      '',
      '![SvgXss](data:image/svg+xml;base64,PHN2Zz4=)',
      '',
      '![JsImg](javascript:alert(1))',
      '',
      '[BadLink](javascript:alert(2)) and [DataLink](data:text/html,hi) and [Ok](mailto:dev@example.com)'
    ].join('\n');

    const result = migrateNotebookV1ToV2({
      version: 1,
      cells: [{ id: 'img1', type: 'markdown', source: md }]
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const json = JSON.stringify(result.doc.doc);
    expect(json).toContain('"type":"image"');
    expect(json).toContain('https://example.com/chart.png');
    expect(json).toContain('https://example.com/icon.png');
    expect(json).toContain('![SvgXss](data:image/svg+xml;base64,PHN2Zz4=)');
    expect(json).toContain('![JsImg](javascript:alert(1))');
    expect(json).toContain('[BadLink](javascript:alert(2))');
    expect(json).toContain('[DataLink](data:text/html,hi)');
    expect(json).toContain('mailto:dev@example.com');
    // Disallowed URIs must never become image src or link href attrs.
    expect(json).not.toContain('"src":"data:');
    expect(json).not.toContain('"src":"javascript:');
    expect(json).not.toContain('"href":"javascript:');
    expect(json).not.toContain('"href":"data:');
  });

  it('migrates nested lists and task lists inside blockquotes', () => {
    const md = [
      '> - [x] outer task',
      '>   - [ ] inner task',
      '>   - bullet child',
      '>     1. ordered grandchild'
    ].join('\n');

    const result = migrateNotebookV1ToV2({
      version: 1,
      cells: [{ id: 'q1', type: 'markdown', source: md }]
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const quote = result.doc.doc.content[0];
    expect(quote.type).toBe('blockquote');
    expect(quote.content?.[0].type).toBe('taskList');
    const json = JSON.stringify(quote);
    expect(json).toContain('"checked":true');
    expect(json).toContain('"checked":false');
    expect(json).toContain('"type":"bulletList"');
    expect(json).toContain('"type":"orderedList"');
  });

  it('migrates GFM tables including escaped pipes inside inline code', () => {
    const md = ['| Col A | Col B |', '| --- | --- |', '| val | `a \\| b` |'].join('\n');

    const result = migrateNotebookV1ToV2({
      version: 1,
      cells: [{ id: 't1', type: 'markdown', source: md }]
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.doc.doc.content[0].type).toBe('table');
    expect(JSON.stringify(result.doc.doc)).toContain('a | b');
  });

  it('migrates code fences containing backticks and preserves fenced sql as codeBlock(sql)', () => {
    const md = [
      '````markdown',
      '```sql',
      'SELECT 1;',
      '```',
      '````',
      '',
      '```sql',
      'SELECT * FROM orders;',
      '```'
    ].join('\n');

    const result = migrateNotebookV1ToV2({
      version: 1,
      cells: [{ id: 'cb1', type: 'markdown', source: md }]
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.doc.doc.content).toEqual([
      {
        type: 'codeBlock',
        attrs: { language: 'markdown' },
        content: [{ type: 'text', text: '```sql\nSELECT 1;\n```' }]
      },
      {
        type: 'codeBlock',
        attrs: { language: 'sql' },
        content: [{ type: 'text', text: 'SELECT * FROM orders;' }]
      }
    ]);
  });

  it('is idempotent: migrated v2 serializes to markdown and re-parses unchanged', () => {
    const md = [
      '# Overview',
      '',
      'Paragraph with **bold**, *italic*, ~~strike~~, `code`, and [link](https://example.com).',
      '',
      '<div>raw html</div>',
      '',
      'Inline <span>html</span> text.',
      '',
      'Footnote[^1] and [docs][d].',
      '',
      '[^1]: Footnote body',
      '',
      '[d]: https://example.com/d "Docs"',
      '',
      '![Logo](https://example.com/logo.png)',
      '',
      '> - [x] outer',
      '>   - [ ] inner',
      '>   - bullet',
      '>     1. ordered',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | `x \\| y` |',
      '',
      '---',
      '',
      '````markdown',
      '```sql',
      'SELECT 1;',
      '```',
      '````'
    ].join('\n');

    const migrated = migrateNotebookV1ToV2({
      version: 1,
      cells: [
        { id: 'm1', type: 'markdown', source: md },
        { id: 'q1', type: 'query', source: 'SELECT count(*) FROM events;' }
      ]
    });
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;

    const md1 = serializeNotebookMarkdown(migrated.doc.doc);
    const reparsed1 = parseNotebookMarkdown(md1);
    expect(reparsed1).toEqual(migrated.doc.doc);

    const md2 = serializeNotebookMarkdown(reparsed1);
    expect(md2).toBe(md1);
  });

  it('fails closed on unknown cell type, missing text, and invalid cell entry', () => {
    const badType = migrateNotebookV1ToV2({
      version: 1,
      cells: [{ id: '1', type: 'dashboard', source: '{}' }]
    });
    expect(badType.ok).toBe(false);

    const missingText = migrateNotebookV1ToV2({
      version: 1,
      cells: [{ id: '1', type: 'markdown' }]
    });
    expect(missingText.ok).toBe(false);

    const badCell = migrateNotebookV1ToV2({
      version: 1,
      cells: [null as never]
    });
    expect(badCell.ok).toBe(false);
  });

  it('verifyTextPreserved fails closed if query text, markdown text, or hr is dropped', () => {
    const baseDoc: NotebookDocumentV2 = {
      version: 2,
      title: 'Test',
      createdAt: 'a',
      updatedAt: 'a',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }]
      }
    };

    expect(verifyTextPreserved([{ type: 'query', text: 'SELECT 1' }], baseDoc).ok).toBe(false);
    expect(verifyTextPreserved([{ type: 'markdown', text: 'missing sentence' }], baseDoc).ok).toBe(
      false
    );
    expect(verifyTextPreserved([{ type: 'markdown', text: '---' }], baseDoc).ok).toBe(false);
  });

  it('preserves linked images ([![img](...)]) without dropping either the image or the link', () => {
    const raw = JSON.stringify({
      version: 1,
      cells: [{ id: 'li1', type: 'markdown', source: '[![img](http://x/i.png)](http://x "t")' }]
    });
    const res = validateNotebookJson(raw, 'cloud');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const json = JSON.stringify(res.doc.doc);
    expect(json).toContain('"type":"image"');
    expect(json).toContain('http://x/i.png');
    expect(json).toContain('"href":"http://x"');
  });

  it('preserves paragraphs and fenced code blocks inside loose list items', () => {
    const source = '1. a\n\n   para in item\n\n   ```\n   code\n   ```\n2. b';
    const res = validateNotebookJson(
      JSON.stringify({ version: 1, cells: [{ id: 'lc1', type: 'markdown', source }] }),
      'cloud'
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const json = JSON.stringify(res.doc.doc);
    expect(json).toContain('para in item');
    expect(json).toContain('"type":"codeBlock"');
    expect(json).toContain('"text":"code"');
  });

  it('preserves backslash and trailing-space hard breaks and combined heading + breaks', () => {
    const cases = [
      'hard\\\nnext',
      'hard  \nnext',
      '# Heading\n\nFirst line  \nSecond line\\\nThird line\n\nEnd'
    ];
    for (const source of cases) {
      const res = validateNotebookJson(
        JSON.stringify({ version: 1, cells: [{ id: 'hb', type: 'markdown', source }] }),
        'cloud'
      );
      expect(res.ok, source).toBe(true);
      if (!res.ok) continue;
      expect(JSON.stringify(res.doc.doc)).toContain('"type":"hardBreak"');
    }
  });

  it('preserves literal "# " prefix for headings inside list items', () => {
    const res = validateNotebookJson(
      JSON.stringify({
        version: 1,
        cells: [{ id: 'hl1', type: 'markdown', source: '- # heading in list\n- ## **bold** sub' }]
      }),
      'cloud'
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const json = JSON.stringify(res.doc.doc);
    expect(json).toContain('# ');
    expect(json).toContain('heading in list');
    expect(json).toContain('## ');
    expect(json).toContain('bold');
  });

  it('verifyTextPreserved catches real loss when a word, link, or code block is removed from a migrated doc', () => {
    const source = [
      'Intro alpha beta gamma.',
      '',
      'See [Target](https://example.org/target) for details.',
      '',
      '```sql',
      'SELECT unique_marker FROM t;',
      '```'
    ].join('\n');
    const migrated = migrateNotebookV1ToV2({
      version: 1,
      cells: [{ id: 'loss1', type: 'markdown', source }]
    });
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;

    const cells = [{ type: 'markdown' as const, text: source }];

    // 1) Delete a word
    const droppedWord: NotebookDocumentV2 = structuredClone(migrated.doc);
    droppedWord.doc.content[0].content = [{ type: 'text', text: 'Intro alpha gamma.' }];
    expect(verifyTextPreserved(cells, droppedWord).ok).toBe(false);

    // 2) Delete a link mark href
    const droppedLink: NotebookDocumentV2 = structuredClone(migrated.doc);
    droppedLink.doc.content[1].content = [{ type: 'text', text: 'See Target for details.' }];
    expect(verifyTextPreserved(cells, droppedLink).ok).toBe(false);

    // 3) Delete the code block
    const droppedCode: NotebookDocumentV2 = structuredClone(migrated.doc);
    droppedCode.doc.content = droppedCode.doc.content.slice(0, 2);
    expect(verifyTextPreserved(cells, droppedCode).ok).toBe(false);
  });

  it('migrates a combined generated document containing nested lists+code, quotes, tables, breaks, escapes, entities, autolinks, linked images, and setext headings', () => {
    const lines = [
      'Setext Title',
      '============',
      '',
      'Setext Subtitle',
      '---------------',
      '',
      'Entities &amp; &lt;tag&gt; &copy; and escapes \\*literal\\* \\[brackets\\] \\#hash.',
      '',
      'Autolink https://example.com/path?a=1&b=2 and <mailto:team@example.com>.',
      '',
      'Line one  ',
      'Line two\\',
      'Line three',
      '',
      '[![Badge](https://example.com/badge.png)](https://example.com/build "CI")',
      '',
      '> Quoted line with **bold** and *italic*',
      '> 1. first item',
      '>',
      '>    item paragraph',
      '>',
      '>    ```sql',
      '>    SELECT 1;',
      '>    ```',
      '> 2. second item',
      '>    - [x] done',
      '>    - [ ] todo',
      '',
      '| Name | Expression |',
      '| --- | --- |',
      '| pipe | `a \\| b` |',
      '| unescapedPipe | `string | undefined` |',
      '| link | [go](https://example.com/go) |',
      '',
      '- Wrapped `codespan` and a@b.com autolink followed by wrapped lines ending in',
      '  on) without opening it and',
      '  so. Plain continuation.',
      '  ```ts',
      '  const x = 1;',
      '  ```',
      '  Continuation with `inline` after fenced code inside a list item.',
      '',
      '- # heading in list'
    ];
    const source = lines.join('\n');
    const res = validateNotebookJson(
      JSON.stringify({ version: 1, cells: [{ id: 'gen', type: 'markdown', source }] }),
      'cloud'
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const json = JSON.stringify(res.doc.doc);
    for (const token of [
      'Setext Title',
      'Setext Subtitle',
      '*literal*',
      '[brackets]',
      '#hash',
      'https://example.com/path?a=1&b=2',
      'mailto:team@example.com',
      'Line one',
      'Line two',
      'Line three',
      'https://example.com/badge.png',
      'https://example.com/build',
      'item paragraph',
      'SELECT 1;',
      'a | b',
      'string | undefined',
      'https://example.com/go',
      'mailto:a@b.com',
      'on) without opening it',
      'so. Plain continuation.',
      'Continuation with ',
      'heading in list'
    ]) {
      expect(json).toContain(token);
    }
  });

  it('preserves malformed pipe+dash tables with mismatched column counts without 1-char splitting (E/F-FINDINGS)', () => {
    const malformed = [
      '| ID | Severity | Area |',
      '| --- | --- | --- | --- |',
      '| F-1 | high | export |'
    ].join('\n');
    const res = validateNotebookJson(
      JSON.stringify({ version: 1, cells: [{ id: 'm', type: 'markdown', source: malformed }] }),
      'file'
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(JSON.stringify(res.doc.doc)).toContain('Severity');
    }
  });

  it('prefers documentName over metadata.title and top-level title when migrating v1 notebooks', () => {
    const res = migrateNotebookV1ToV2(
      {
        version: 1,
        title: 'Stale Top Title',
        metadata: { title: 'Untitled Notebook' },
        cells: [{ id: 'c1', type: 'markdown', source: 'Body' }]
      },
      {
        documentName: 'Cloud Doc Name',
        fallbackTitle: 'Fallback Title',
        now: '2026-11-26T10:00:00.000Z'
      }
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.doc.title).toBe('Cloud Doc Name');
    }
  });

  it('keeps colour markup and darang://page links in v1 Markdown as literal text with unchanged output', () => {
    const md = [
      'Inline <span data-note-color="red">tag</span> and <mark data-note-bg="yellow">mark</mark>.',
      '',
      '[📄 Nested](darang://page/child-1)'
    ].join('\n');
    const res = migrateNotebookV1ToV2({
      version: 1,
      cells: [{ id: 'c1', type: 'markdown', source: md }]
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const json = JSON.stringify(res.doc.doc);
    expect(json).not.toContain('"type":"textColor"');
    expect(json).not.toContain('"type":"textHighlight"');
    expect(json).not.toContain('"type":"pageBlock"');
    expect(json).not.toContain('"type":"link"');
    expect(json).toContain('<span data-note-color=\\"red\\">');
    expect(json).toContain('[📄 Nested](darang://page/child-1)');
  });
});
