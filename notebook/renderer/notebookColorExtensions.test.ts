// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { DOMParser as PmDOMParser, DOMSerializer } from '@tiptap/pm/model';
import type { NotebookDocumentV2, ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';
import {
  canonicalNotebookHash,
  serializeNotebookV2,
  stripDefaultNotebookAttrs
} from '@ext/notebook/shared/notebookDocument';
import { validateNotebookJson } from '@ext/notebook/renderer/notebookSerialization';
import {
  getNotebookProseMirrorSchema,
  notebookSchemaExtensions,
  parseNotebookMarkdown,
  serializeNotebookMarkdown
} from '@ext/notebook/renderer/notebookSchema';
import { NOTE_COLOR_IDS } from '@ext/notebook/renderer/noteColors';
import { NOTE_COLOR_BLOCK_TYPES } from '@ext/notebook/renderer/notebookColorExtensions';

function createHeadlessEditor(doc?: ProseMirrorDoc): Editor {
  return new Editor({
    extensions: notebookSchemaExtensions,
    content: doc ?? { type: 'doc', content: [{ type: 'paragraph' }] }
  });
}

describe('notebookColorExtensions contract', () => {
  it('supports textColor, textHighlight, blockTextColor, and blockBackground round-trip in JSON, HTML, and Markdown', () => {
    const schema = getNotebookProseMirrorSchema();
    const doc: ProseMirrorDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockTextColor: 'blue', blockBackground: 'yellow' },
          content: [
            { type: 'text', text: 'Plain ' },
            { type: 'text', text: 'red', marks: [{ type: 'textColor', attrs: { color: 'red' } }] },
            {
              type: 'text',
              text: 'marked',
              marks: [
                { type: 'textColor', attrs: { color: 'purple' } },
                { type: 'textHighlight', attrs: { color: 'pink' } }
              ]
            }
          ]
        },
        {
          type: 'heading',
          attrs: { level: 2, blockBackground: 'green' },
          content: [{ type: 'text', text: 'Green Heading' }]
        },
        {
          type: 'blockquote',
          attrs: { blockTextColor: 'brown' },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Quoted' }] }]
        },
        {
          type: 'bulletList',
          attrs: { blockBackground: 'orange' },
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B' }] }]
            }
          ]
        },
        {
          type: 'orderedList',
          attrs: { start: 1, type: null, blockTextColor: 'gray' },
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'O' }] }]
            }
          ]
        },
        {
          type: 'taskList',
          attrs: { blockBackground: 'purple' },
          content: [
            {
              type: 'taskItem',
              attrs: { checked: true },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'T' }] }]
            }
          ]
        },
        {
          type: 'codeBlock',
          attrs: { language: 'sql', blockBackground: 'blue' },
          content: [{ type: 'text', text: 'SELECT 1;' }]
        },
        {
          type: 'pageBlock',
          attrs: {
            pageId: 'child-1',
            title: 'Child',
            blockTextColor: 'red',
            blockBackground: 'gray'
          }
        }
      ]
    };

    // 1. JSON save -> validate -> reload
    const v2: NotebookDocumentV2 = {
      version: 2,
      title: 'Coloured Note',
      doc,
      createdAt: '2026-11-27T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z'
    };
    const reloaded = validateNotebookJson(serializeNotebookV2(v2), 'cloud');
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    expect(reloaded.doc.doc).toEqual(doc);

    // 2. HTML serialization & in-app copy/paste parse
    const pmDoc = schema.nodeFromJSON(doc);
    const container = document.createElement('div');
    container.appendChild(DOMSerializer.fromSchema(schema).serializeFragment(pmDoc.content));
    const html = container.innerHTML;

    expect(html).toContain('<span data-note-color="red">red</span>');
    expect(html).toContain('data-note-bg="pink"');
    expect(html).toContain('data-note-block-color="blue"');
    expect(html).toContain('data-note-block-bg="yellow"');
    expect(html).toContain('data-type="page-block"');

    const parsedBack = stripDefaultNotebookAttrs(
      PmDOMParser.fromSchema(schema).parse(container).toJSON() as ProseMirrorDoc
    );
    expect(canonicalNotebookHash({ version: 2, title: 'x', doc: parsedBack })).toBe(
      canonicalNotebookHash({ version: 2, title: 'x', doc })
    );

    // 3. Markdown output drops colours and keeps text
    const md = serializeNotebookMarkdown(doc);
    expect(md).toContain('Plain redmarked');
    expect(md).toContain('## Green Heading');
    expect(md).toContain('[📄 Child](darang://page/child-1)');
    expect(md).not.toContain('data-note-color');
    expect(md).not.toContain('data-note-bg');
    expect(md).not.toContain('data-note-block');
  });

  it('attaches block attributes to the exact 8 allowed block types and excludes table & horizontalRule', () => {
    const schema = getNotebookProseMirrorSchema();
    for (const blockType of NOTE_COLOR_BLOCK_TYPES) {
      expect(schema.nodes[blockType]?.spec.attrs).toHaveProperty('blockTextColor');
      expect(schema.nodes[blockType]?.spec.attrs).toHaveProperty('blockBackground');
    }
    expect(schema.nodes.table?.spec.attrs ?? {}).not.toHaveProperty('blockTextColor');
    expect(schema.nodes.table?.spec.attrs ?? {}).not.toHaveProperty('blockBackground');
    expect(schema.nodes.horizontalRule?.spec.attrs ?? {}).not.toHaveProperty('blockTextColor');
    expect(schema.nodes.horizontalRule?.spec.attrs ?? {}).not.toHaveProperty('blockBackground');
  });

  it('maps external CSS colours on HTML paste and ignores near-black, near-white, and transparent', () => {
    const schema = getNotebookProseMirrorSchema();
    const wrapper = document.createElement('div');
    wrapper.innerHTML = [
      '<p style="color: #000000; background-color: transparent">',
      '<span style="color: #dc2626; background-color: #fef08a">alert</span>',
      '<mark style="background-color: rgb(191, 219, 254)">sky</mark>',
      '<span style="color: rgb(255, 255, 255); background-color: #ffffff">plain</span>',
      '</p>',
      '<pre style="background-color: #dcfce7">SELECT 1;</pre>'
    ].join('');

    const parsed = stripDefaultNotebookAttrs(
      PmDOMParser.fromSchema(schema).parse(wrapper).toJSON() as ProseMirrorDoc
    );

    expect(parsed.content[0]).toEqual({
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'alert',
          marks: [
            { type: 'textColor', attrs: { color: 'red' } },
            { type: 'textHighlight', attrs: { color: 'yellow' } }
          ]
        },
        {
          type: 'text',
          text: 'sky',
          marks: [{ type: 'textHighlight', attrs: { color: 'blue' } }]
        },
        {
          type: 'text',
          text: 'plain'
        }
      ]
    });
    expect(parsed.content[1]).toEqual({
      type: 'codeBlock',
      attrs: { language: null, blockBackground: 'green' },
      content: [{ type: 'text', text: 'SELECT 1;' }]
    });
  });

  it('does not double-apply inline textColor/textHighlight marks when pasting styled block elements', () => {
    const schema = getNotebookProseMirrorSchema();
    const wrapper = document.createElement('div');
    wrapper.innerHTML = [
      '<p style="color: #dc2626">Red para</p>',
      '<p style="background-color: #fef08a">Yellow bg para</p>',
      '<h2 style="color: #dc2626; background-color: #dcfce7">Styled heading</h2>',
      '<p style="color: #dc2626"><span style="color: #2563eb">Blue inside red</span></p>',
      '<p><a href="https://example.com" style="color: #dc2626">Red link</a></p>'
    ].join('');

    const parsed = stripDefaultNotebookAttrs(
      PmDOMParser.fromSchema(schema).parse(wrapper).toJSON() as ProseMirrorDoc
    );

    expect(parsed.content[0]).toEqual({
      type: 'paragraph',
      attrs: { blockTextColor: 'red' },
      content: [{ type: 'text', text: 'Red para' }]
    });
    expect(parsed.content[1]).toEqual({
      type: 'paragraph',
      attrs: { blockBackground: 'yellow' },
      content: [{ type: 'text', text: 'Yellow bg para' }]
    });
    expect(parsed.content[2]).toEqual({
      type: 'heading',
      attrs: { level: 2, blockTextColor: 'red', blockBackground: 'green' },
      content: [{ type: 'text', text: 'Styled heading' }]
    });
    expect(parsed.content[3]).toEqual({
      type: 'paragraph',
      attrs: { blockTextColor: 'red' },
      content: [
        {
          type: 'text',
          text: 'Blue inside red',
          marks: [{ type: 'textColor', attrs: { color: 'blue' } }]
        }
      ]
    });
    expect(parsed.content[4]).toEqual({
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'Red link',
          marks: [
            {
              type: 'link',
              attrs: {
                href: 'https://example.com',
                target: '_blank',
                rel: 'noopener noreferrer nofollow',
                class: null,
                title: null
              }
            },
            { type: 'textColor', attrs: { color: 'red' } }
          ]
        }
      ]
    });
  });

  it('preserves yellow highlight for <mark style="..."> without background-color and ignores transparent mark bg', () => {
    const schema = getNotebookProseMirrorSchema();
    const wrapper = document.createElement('div');
    wrapper.innerHTML = [
      '<p><mark style="padding: 2px">Marked with style</mark></p>',
      '<p><mark style="background-color: transparent">Cleared mark</mark></p>',
      '<p><mark style="color: #dc2626; padding: 2px">Red on yellow</mark></p>'
    ].join('');

    const parsed = stripDefaultNotebookAttrs(
      PmDOMParser.fromSchema(schema).parse(wrapper).toJSON() as ProseMirrorDoc
    );

    expect(parsed.content[0]).toEqual({
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'Marked with style',
          marks: [{ type: 'textHighlight', attrs: { color: 'yellow' } }]
        }
      ]
    });
    expect(parsed.content[1]).toEqual({
      type: 'paragraph',
      content: [{ type: 'text', text: 'Cleared mark' }]
    });
    expect(parsed.content[2]).toEqual({
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'Red on yellow',
          marks: [
            { type: 'textColor', attrs: { color: 'red' } },
            { type: 'textHighlight', attrs: { color: 'yellow' } }
          ]
        }
      ]
    });
  });

  it('keeps uncoloured documents identical to pre-colour JSON after stripDefaultNotebookAttrs and parseNotebookMarkdown', () => {
    const editor = createHeadlessEditor();
    editor.commands.insertContent('Hello world');
    const stripped = stripDefaultNotebookAttrs(editor.getJSON() as ProseMirrorDoc);
    expect(stripped).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello world' }] }]
    });

    const fromMd = parseNotebookMarkdown('Hello world');
    expect(fromMd).toEqual(stripped);
    expect(canonicalNotebookHash({ version: 2, title: 'T', doc: fromMd })).toBe(
      canonicalNotebookHash({
        version: 2,
        title: 'T',
        doc: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              attrs: { blockTextColor: null, blockBackground: null },
              content: [{ type: 'text', text: 'Hello world' }]
            }
          ]
        }
      })
    );
    editor.destroy();
  });

  it('supports editor colour commands for all 9 colour ids', () => {
    const editor = createHeadlessEditor({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Sample' }] }]
    });
    editor.commands.setTextSelection({ from: 1, to: 7 });
    for (const id of NOTE_COLOR_IDS) {
      expect(editor.commands.setNotebookTextColor(id)).toBe(true);
      expect(editor.commands.setNotebookTextHighlight(id)).toBe(true);
      expect(editor.commands.setNotebookBlockTextColor(id)).toBe(true);
      expect(editor.commands.setNotebookBlockBackground(id)).toBe(true);
    }
    expect(editor.commands.unsetNotebookTextColor()).toBe(true);
    expect(editor.commands.unsetNotebookTextHighlight()).toBe(true);
    expect(editor.commands.setNotebookBlockTextColor(null)).toBe(true);
    expect(editor.commands.setNotebookBlockBackground(null)).toBe(true);

    expect(stripDefaultNotebookAttrs(editor.getJSON() as ProseMirrorDoc)).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Sample' }] }]
    });
    editor.destroy();
  });
});
