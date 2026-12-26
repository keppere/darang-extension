// @vitest-environment happy-dom
import { Editor } from '@tiptap/core';
import { lazy } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window: Record<string, unknown> };
  w.window.electron = new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) });
});

import type { ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';
import {
  canonicalNotebookHash,
  serializeNotebookV2,
  stripDefaultNotebookAttrs
} from '@ext/notebook/shared/notebookDocument';
import { toEditorDoc, toStoredDoc } from '@ext/notebook/renderer/extensionBlocks';
import { createNotebookEditorExtensions } from '@ext/notebook/renderer/notebookEditorExtensions';
import { validateNotebookJson } from '@ext/notebook/renderer/notebookSerialization';
import {
  parseNotebookMarkdown,
  serializeNotebookMarkdown
} from '@ext/notebook/renderer/notebookSchema';
import { filterSlashCommands } from '@ext/notebook/renderer/SlashMenu';
import { registerNotebookBlock } from '@host/renderer/notebookBlocks';
import { parseMarkdownToSlice } from '@ext/notebook/renderer/markdownPaste';

const TEXT = '{ "collectionId":"c1",\n  "requestId": "r1" }';

const stored = (language: string, text: string, attrs = {}): ProseMirrorDoc => ({
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Before' }] },
    { type: 'codeBlock', attrs: { language, ...attrs }, content: [{ type: 'text', text }] },
    { type: 'paragraph' }
  ]
});

const notebook = (doc: ProseMirrorDoc) =>
  serializeNotebookV2({
    version: 2,
    title: 'N',
    doc,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  });

describe('a block of another extension', () => {
  let editor: Editor | undefined;
  const edit = (doc: ProseMirrorDoc) => {
    editor = new Editor({
      extensions: createNotebookEditorExtensions(),
      content: toEditorDoc(doc)
    });
    return editor;
  };
  const saved = (from: Editor) =>
    toStoredDoc(stripDefaultNotebookAttrs(from.getJSON() as ProseMirrorDoc));

  afterEach(() => editor?.destroy());

  it('is saved as a code block that every version opens', () => {
    const doc = stored('darang-block:http.request', TEXT);
    expect(validateNotebookJson(notebook(doc))).toMatchObject({ ok: true });
  });

  it('comes back from the editor word for word, also one nobody here knows', () => {
    for (const doc of [
      stored('darang-block:http.request', TEXT, { blockBackground: 'blue' }),
      stored('darang-block:unknown.thing', '{"a":[1,{"b":null}]}')
    ]) {
      const opened = edit(doc);
      expect(opened.state.doc.child(1).type.name).toBe('extensionBlock');
      expect(saved(opened)).toEqual(doc);
      expect(canonicalNotebookHash({ version: 2, title: '', doc: saved(opened) })).toBe(
        canonicalNotebookHash({ version: 2, title: '', doc })
      );
      opened.destroy();
    }
  });

  it('is found inside a quote', () => {
    const [, block] = stored('darang-block:a.b', '{}').content;
    const doc: ProseMirrorDoc = {
      type: 'doc',
      content: [{ type: 'blockquote', content: [block] }, { type: 'paragraph' }]
    };
    const opened = edit(doc);
    expect(opened.state.doc.child(0).child(0).type.name).toBe('extensionBlock');
    expect(saved(opened)).toEqual(doc);
  });

  it('stays a code block when its text is not a config', () => {
    for (const doc of [
      stored('darang-block:http.request', '{"half'),
      stored('darang-block:http.request', '[1]'),
      stored('darang-block:', '{}'),
      stored('darang-block:two words', '{}'),
      stored('json', '{}')
    ]) {
      expect(toEditorDoc(doc)).toBe(doc);
      expect(toStoredDoc(doc)).toBe(doc);
    }
  });

  it('is offered while its extension runs, not in a table, and is inserted with a line after it', () => {
    const opened = edit({ type: 'doc', content: [{ type: 'paragraph' }] });
    const offered = () => filterSlashCommands('feed', opened).map(({ id }) => id);
    expect(offered()).toEqual([]);
    const registration = registerNotebookBlock('acme', {
      id: 'feed',
      title: 'Feed',
      description: 'A feed',
      keywords: [],
      icon: () => null,
      component: lazy(async () => ({ default: () => null }))
    });
    expect(offered()).toEqual(['acme.feed']);
    filterSlashCommands('feed', opened)[0].command(opened, { from: 1, to: 1 });
    expect(saved(opened).content.map(({ type, attrs }) => [type, attrs?.language])).toEqual([
      ['codeBlock', 'darang-block:acme.feed'],
      ['paragraph', undefined]
    ]);
    opened.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] });
    opened.commands.insertTable({ rows: 1, cols: 1 });
    expect(offered()).toEqual([]);
    registration.dispose();
    expect(offered()).toEqual([]);
  });

  it('goes through Markdown and through the clipboard', () => {
    const doc = stored('darang-block:http.request', TEXT);
    const opened = edit(doc);
    const markdown = serializeNotebookMarkdown(doc);
    expect(parseNotebookMarkdown(markdown).content[1]).toEqual(
      expect.objectContaining({ type: 'codeBlock' })
    );
    expect(parseMarkdownToSlice(markdown, opened.schema).content.child(1).attrs).toMatchObject({
      kind: 'http.request',
      text: TEXT
    });

    const html = opened.getHTML();
    opened.commands.setContent(html);
    expect(opened.state.doc.child(1).attrs).toMatchObject({ kind: 'http.request', text: TEXT });
  });

  it('leaves pasted text that only has a block in it', () => {
    const opened = edit({ type: 'doc', content: [{ type: 'paragraph' }] });
    opened.commands.setContent(
      '<pre>before <code class="language-darang-block:a.b">{}</code> after</pre>'
    );
    expect(opened.getText()).toContain('before {} after');
  });

  it('is saved so that it opens again, whatever the document held', () => {
    const block = { type: 'extensionBlock', attrs: { kind: 'a.b', text: '', language: 'json' } };
    expect(toStoredDoc({ type: 'doc', content: [block] }).content).toEqual([
      {
        type: 'codeBlock',
        attrs: { language: 'darang-block:a.b' },
        content: [{ type: 'text', text: '{}' }]
      }
    ]);
  });
});
