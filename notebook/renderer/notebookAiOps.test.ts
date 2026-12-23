// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';
import { appendBlockNodeToDoc, applyNotebookEdits } from '@ext/notebook/renderer/notebookAiOps';
import {
  parseNotebookMarkdown,
  serializeNotebookMarkdown
} from '@ext/notebook/renderer/notebookSchema';

describe('notebookAiOps', () => {
  it('replaces, appends, and deletes heading sections accurately', () => {
    const initial: ProseMirrorDoc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        {
          type: 'heading',
          attrs: { level: 2, noteColor: 'amber' },
          content: [{ type: 'text', text: 'Setup' }]
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Old setup' }] },
        { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Env' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'NODE_ENV=dev' }] },
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Results' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Pending' }] }
      ]
    };

    const replaced = applyNotebookEdits(initial, [
      { section: 'Setup', mode: 'replace', markdown: '## Setup\n\nNew step 1\n\nNew step 2' }
    ]);
    // Heading attributes preserved and duplicate leading heading stripped.
    const setupHeading = replaced.content.find(
      n => n.type === 'heading' && n.content?.[0]?.text === 'Setup'
    );
    expect(setupHeading?.attrs?.noteColor).toBe('amber');
    const replacedMd = serializeNotebookMarkdown(replaced);
    expect(replacedMd).toContain('New step 1');
    expect(replacedMd).not.toContain('Old setup');
    expect(replacedMd).not.toContain('NODE_ENV=dev');
    expect(replacedMd).toContain('## Results');

    const appended = applyNotebookEdits(initial, [
      { section: 'Setup', mode: 'append', markdown: 'Extra note' }
    ]);
    const appendedMd = serializeNotebookMarkdown(appended);
    expect(appendedMd.indexOf('Extra note')).toBeGreaterThan(appendedMd.indexOf('NODE_ENV=dev'));
    expect(appendedMd.indexOf('Extra note')).toBeLessThan(appendedMd.indexOf('## Results'));

    const deleted = applyNotebookEdits(initial, [{ section: 'Setup', mode: 'delete' }]);
    const deletedMd = serializeNotebookMarkdown(deleted);
    expect(deletedMd).not.toContain('Setup');
    expect(deletedMd).not.toContain('Old setup');
    expect(deletedMd).not.toContain('NODE_ENV=dev');
    expect(deletedMd).toContain('## Results');
  });

  it('throws on missing or ambiguous section headings', () => {
    const doc = parseNotebookMarkdown('# Intro\n\n## Notes\n\nA\n\n## Notes\n\nB');
    expect(() =>
      applyNotebookEdits(doc, [{ section: 'Missing', mode: 'replace', markdown: 'x' }])
    ).toThrow(/not found/i);
    expect(() =>
      applyNotebookEdits(doc, [{ section: 'Notes', mode: 'replace', markdown: 'x' }])
    ).toThrow(/multiple sections/i);
  });

  it('applies find/replace without dropping pageBlock/pageLink nodes or untouched block colors', () => {
    const doc: ProseMirrorDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { noteColor: 'sky' },
          content: [{ type: 'text', text: 'Draft foo one and foo two' }]
        },
        {
          type: 'pageBlock',
          attrs: { pageId: 'subpage-1' }
        },
        {
          type: 'paragraph',
          attrs: { noteColor: 'mint' },
          content: [
            { type: 'text', text: 'See foo ref: ' },
            { type: 'pageLink', attrs: { pageId: 'subpage-2' } }
          ]
        }
      ]
    };

    const single = applyNotebookEdits(doc, [{ find: 'foo', replace: 'bar' }]);
    expect(single.content[0].attrs?.noteColor).toBe('sky');
    expect(single.content[0].content?.[0]?.text).toBe('Draft bar one and foo two');
    expect(single.content[1]).toEqual({ type: 'pageBlock', attrs: { pageId: 'subpage-1' } });
    expect(single.content[2].attrs?.noteColor).toBe('mint');
    expect(single.content[2].content?.[1]).toEqual({
      type: 'pageLink',
      attrs: { pageId: 'subpage-2' }
    });

    const all = applyNotebookEdits(doc, [{ find: 'foo', replace: 'bar', replaceAll: true }]);
    expect(all.content[0].content?.[0]?.text).toBe('Draft bar one and bar two');
    expect(all.content[1]).toEqual({ type: 'pageBlock', attrs: { pageId: 'subpage-1' } });
    expect(all.content[2].content?.[0]?.text).toBe('See bar ref: ');
    expect(all.content[2].content?.[1]).toEqual({
      type: 'pageLink',
      attrs: { pageId: 'subpage-2' }
    });
  });

  it('supports multi-paragraph find/replace and falls back to empty doc on full delete', () => {
    const doc = parseNotebookMarkdown('Alpha\n\nBeta\n\nGamma');
    const replaced = applyNotebookEdits(doc, [{ find: 'Alpha\n\nBeta', replace: 'Combined' }]);
    expect(serializeNotebookMarkdown(replaced)).toBe('Combined\n\nGamma');

    const cleared = applyNotebookEdits(parseNotebookMarkdown('## Only'), [
      { section: 'Only', mode: 'delete' }
    ]);
    expect(cleared).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });

    expect(() => applyNotebookEdits(doc, [{ find: 'does-not-exist', replace: 'x' }])).toThrow(
      /not found/i
    );
  });

  it('appends pageBlock/pageLink nodes at end or inside a target section', () => {
    const emptyDoc: ProseMirrorDoc = { type: 'doc', content: [{ type: 'paragraph' }] };
    const block = { type: 'pageBlock', attrs: { pageId: 'child-1' } };
    const intoEmpty = appendBlockNodeToDoc(emptyDoc, block);
    expect(intoEmpty.content).toEqual([block]);

    const sectioned = parseNotebookMarkdown('## Intro\n\nHi\n\n## Links\n\nExisting\n\n## End');
    const linkParagraph = {
      type: 'paragraph',
      content: [{ type: 'pageLink', attrs: { pageId: 'doc-2' } }]
    };
    const inserted = appendBlockNodeToDoc(sectioned, linkParagraph, 'Links');
    const endIdx = inserted.content.findIndex(
      n => n.type === 'heading' && n.content?.[0]?.text === 'End'
    );
    expect(inserted.content[endIdx - 1]).toEqual(linkParagraph);
  });
});
