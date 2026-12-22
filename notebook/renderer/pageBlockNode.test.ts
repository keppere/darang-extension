// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { DOMParser as PmDOMParser, DOMSerializer } from '@tiptap/pm/model';
import type { NotebookDocumentV2, ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';
import { stripDefaultNotebookAttrs } from '@ext/notebook/shared/notebookDocument';
import {
  validateNotebookJson,
  serializeNotebookV2
} from '@ext/notebook/renderer/notebookSerialization';
import {
  getNotebookProseMirrorSchema,
  parseNotebookMarkdown,
  serializeNotebookMarkdown,
  validateProseMirrorDoc
} from '@ext/notebook/renderer/notebookSchema';

describe('pageBlockNode contract', () => {
  it('survives JSON save, validate, reload, and in-app HTML copy/paste', () => {
    const doc: ProseMirrorDoc = {
      type: 'doc',
      content: [
        {
          type: 'pageBlock',
          attrs: { pageId: 'page-123', title: 'Architecture Notes' }
        },
        {
          type: 'pageBlock',
          attrs: {
            pageId: 'page-456',
            title: 'Coloured Subpage',
            blockTextColor: 'blue',
            blockBackground: 'gray'
          }
        }
      ]
    };

    const saved: NotebookDocumentV2 = {
      version: 2,
      title: 'Parent',
      doc,
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    };
    const reloaded = validateNotebookJson(serializeNotebookV2(saved), 'cloud');
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    expect(reloaded.doc.doc).toEqual(doc);

    const schema = getNotebookProseMirrorSchema();
    const pmDoc = schema.nodeFromJSON(doc);
    const container = document.createElement('div');
    container.appendChild(DOMSerializer.fromSchema(schema).serializeFragment(pmDoc.content));
    const html = container.innerHTML;
    expect(html).toContain('data-type="page-block"');
    expect(html).toContain('data-page-id="page-123"');
    expect(html).toContain('data-page-title="Architecture Notes"');

    const reparsed = stripDefaultNotebookAttrs(
      PmDOMParser.fromSchema(schema).parse(container).toJSON() as ProseMirrorDoc
    );
    expect(reparsed).toEqual(doc);
  });

  it('serializes to [📄 Title](darang://page/<id>) in Markdown and never parses back into a pageBlock or link', () => {
    const doc: ProseMirrorDoc = {
      type: 'doc',
      content: [
        {
          type: 'pageBlock',
          attrs: { pageId: 'abc-99', title: 'Child Page', blockBackground: 'yellow' }
        }
      ]
    };

    const md = serializeNotebookMarkdown(doc);
    expect(md).toBe('[📄 Child Page](darang://page/abc-99)');

    const reparsed = parseNotebookMarkdown(md);
    expect(reparsed).toEqual({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '[📄 Child Page](darang://page/abc-99)' }]
        }
      ]
    });
  });

  it('ignores malformed page-block HTML without a pageId and rejects invalid pageBlock JSON', () => {
    const schema = getNotebookProseMirrorSchema();
    const badHtml = document.createElement('div');
    badHtml.innerHTML = '<div data-type="page-block" data-page-title="Missing"></div>';
    const parsed = PmDOMParser.fromSchema(schema).parse(badHtml).toJSON() as ProseMirrorDoc;
    expect(JSON.stringify(parsed)).not.toContain('"pageBlock"');

    expect(
      validateProseMirrorDoc({
        type: 'doc',
        content: [{ type: 'pageBlock', attrs: { title: 'No id' } }]
      }).ok
    ).toBe(false);
    expect(
      validateProseMirrorDoc({
        type: 'doc',
        content: [{ type: 'pageBlock', attrs: { pageId: '   ', title: 'Blank id' } }]
      }).ok
    ).toBe(false);
    expect(
      validateProseMirrorDoc({
        type: 'doc',
        content: [{ type: 'pageBlock', attrs: { pageId: 'ok', title: 123 } }]
      }).ok
    ).toBe(false);
  });

  it('supports pageLink JSON round-trip, HTML copy/paste, [🔗 Title](darang://page/<id>) Markdown, and fail-closed validation', () => {
    const doc: ProseMirrorDoc = {
      type: 'doc',
      content: [
        {
          type: 'pageLink',
          attrs: { pageId: 'target-1', title: 'Architecture Link' }
        },
        {
          type: 'pageLink',
          attrs: {
            pageId: 'target-2',
            title: 'Coloured Link',
            blockTextColor: 'purple',
            blockBackground: 'blue'
          }
        }
      ]
    };

    const saved: NotebookDocumentV2 = {
      version: 2,
      title: 'Note',
      doc,
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    };
    const reloaded = validateNotebookJson(serializeNotebookV2(saved), 'cloud');
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    expect(reloaded.doc.doc).toEqual(doc);

    const schema = getNotebookProseMirrorSchema();
    const pmDoc = schema.nodeFromJSON(doc);
    const container = document.createElement('div');
    container.appendChild(DOMSerializer.fromSchema(schema).serializeFragment(pmDoc.content));
    expect(container.innerHTML).toContain('data-type="page-link"');
    expect(container.innerHTML).toContain('data-page-id="target-1"');
    expect(container.innerHTML).toContain('data-page-title="Architecture Link"');

    const reparsed = stripDefaultNotebookAttrs(
      PmDOMParser.fromSchema(schema).parse(container).toJSON() as ProseMirrorDoc
    );
    expect(reparsed).toEqual(doc);

    const md = serializeNotebookMarkdown({
      type: 'doc',
      content: [{ type: 'pageLink', attrs: { pageId: 'target-1', title: 'Architecture Link' } }]
    });
    expect(md).toBe('[🔗 Architecture Link](darang://page/target-1)');

    const reparsedMd = parseNotebookMarkdown(md);
    expect(reparsedMd).toEqual({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '[🔗 Architecture Link](darang://page/target-1)' }]
        }
      ]
    });

    const badHtml = document.createElement('div');
    badHtml.innerHTML = '<div data-type="page-link" data-page-title="Missing"></div>';
    expect(JSON.stringify(PmDOMParser.fromSchema(schema).parse(badHtml).toJSON())).not.toContain(
      '"pageLink"'
    );

    expect(
      validateProseMirrorDoc({
        type: 'doc',
        content: [{ type: 'pageLink', attrs: { title: 'No id' } }]
      }).ok
    ).toBe(false);
    expect(
      validateProseMirrorDoc({
        type: 'doc',
        content: [{ type: 'pageLink', attrs: { pageId: '  ', title: 'Blank' } }]
      }).ok
    ).toBe(false);
    expect(
      validateProseMirrorDoc({
        type: 'doc',
        content: [{ type: 'pageLink', attrs: { pageId: 'ok', title: 99 } }]
      }).ok
    ).toBe(false);
    expect(
      validateProseMirrorDoc({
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
                    content: [{ type: 'pageLink', attrs: { pageId: 'in-table', title: 'Bad' } }]
                  }
                ]
              }
            ]
          }
        ]
      }).ok
    ).toBe(false);
  });
});
