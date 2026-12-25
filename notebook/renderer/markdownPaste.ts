import { Extension } from '@tiptap/core';
import { Fragment, Slice, type Schema } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { EXTENSION_BLOCK_NODE, toEditorDoc } from '@ext/notebook/renderer/extensionBlocks';
import { parseNotebookMarkdown } from '@ext/notebook/renderer/notebookSchema';

/**
 * Parse clipboard text into a ProseMirror `Slice`.
 *
 * Plain-text pastes (`Shift+Paste`) split lines into plain paragraphs; normal
 * text pastes convert Markdown via `notebookSchema.ts`'s lossless parser so
 * GFM headings, lists, task lists, tables, code blocks, links, and images
 * land as native blocks with zero dropped content.
 */
export function parseMarkdownToSlice(text: string, schema: Schema, plain = false): Slice {
  if (!text) {
    return new Slice(Fragment.empty, 0, 0);
  }

  if (plain) {
    const lines = text.split(/\r\n?|\n/);
    const paragraphs = lines.map(line =>
      schema.nodes.paragraph.create(null, line ? schema.text(line) : null)
    );
    const fragment = Fragment.from(paragraphs);
    return paragraphs.length === 1 ? Slice.maxOpen(fragment) : new Slice(fragment, 0, 0);
  }

  const parsedDoc = schema.nodes[EXTENSION_BLOCK_NODE]
    ? toEditorDoc(parseNotebookMarkdown(text))
    : parseNotebookMarkdown(text);
  const pmDoc = schema.nodeFromJSON(parsedDoc);

  if (pmDoc.childCount === 1 && pmDoc.firstChild?.type.name === 'paragraph') {
    return Slice.maxOpen(pmDoc.content);
  }

  return new Slice(pmDoc.content, 0, 0);
}

/** TipTap extension wiring `clipboardTextParser` to `parseMarkdownToSlice`. */
export function createMarkdownPasteExtension(): Extension {
  return Extension.create({
    name: 'notebookMarkdownPaste',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey('notebookMarkdownPaste'),
          props: {
            clipboardTextParser: (text, _$context, plain, view) =>
              parseMarkdownToSlice(text, view.state.schema, plain)
          }
        })
      ];
    }
  });
}
