// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/core';
import type { ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';
import { stripDefaultNotebookAttrs } from '@ext/notebook/shared/notebookDocument';
import { notebookSchemaExtensions } from '@ext/notebook/renderer/notebookSchema';
import {
  applyInlineNoteColor,
  canColorBlock,
  canTurnBlockInto,
  clearBlockColors,
  deleteBlockAt,
  duplicateBlockAt,
  insertEmptyBlockAndOpenSlashMenu,
  resolveActiveTopLevelBlock,
  resolveTopLevelBlock,
  setBlockBackground,
  setBlockTextColor,
  turnBlockInto,
  turnSelectionInto,
  type BlockTurnIntoKind
} from '@ext/notebook/renderer/blockActions';
import {
  clearRecentNoteColors,
  loadRecentNoteColors
} from '@ext/notebook/renderer/noteColorHistory';

function createEditor(content: Record<string, unknown>[]) {
  return new Editor({
    extensions: notebookSchemaExtensions,
    content: { type: 'doc', content }
  });
}

describe('blockActions', () => {
  it('resolves nested positions inside lists and tables to their top-level block', () => {
    const ed = createEditor([
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item' }] }]
          }
        ]
      },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cell' }] }]
              }
            ]
          }
        ]
      }
    ]);

    const listInner = resolveTopLevelBlock(ed.state.doc, 3);
    expect(listInner?.node.type.name).toBe('bulletList');
    expect(listInner?.pos).toBe(0);

    const tablePos = ed.state.doc.firstChild!.nodeSize;
    const tableInner = resolveTopLevelBlock(ed.state.doc, tablePos + 4);
    expect(tableInner?.node.type.name).toBe('table');
    expect(tableInner?.pos).toBe(tablePos);

    ed.commands.setTextSelection(tablePos + 4);
    expect(resolveActiveTopLevelBlock(ed)?.node.type.name).toBe('table');

    ed.destroy();
  });

  it('inserts an empty block with "/" below first, last, list, table, and code blocks in one undo step', () => {
    const ed = createEditor([
      { type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bullet' }] }]
          }
        ]
      },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }]
              }
            ]
          }
        ]
      },
      {
        type: 'codeBlock',
        attrs: { language: 'sql' },
        content: [{ type: 'text', text: 'SELECT 1;' }]
      }
    ]);

    const lastPos = ed.state.doc.content.size - ed.state.doc.lastChild!.nodeSize;
    expect(insertEmptyBlockAndOpenSlashMenu(ed, lastPos)).toBe(true);
    expect(ed.getJSON().content).toHaveLength(5);
    expect(ed.getJSON().content?.[4]).toMatchObject({
      type: 'paragraph',
      content: [{ type: 'text', text: '/' }]
    });

    // Single undo removes the inserted "/" block.
    expect(ed.commands.undo()).toBe(true);
    expect(ed.state.doc.textContent).not.toContain('/');

    // Works on first block too, and single undo restores exact length when doc ends in paragraph.
    const ed2 = createEditor([
      { type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Last' }] }
    ]);
    expect(insertEmptyBlockAndOpenSlashMenu(ed2, 0)).toBe(true);
    expect(ed2.getJSON().content).toHaveLength(3);
    expect(ed2.getJSON().content?.[1]).toMatchObject({
      type: 'paragraph',
      content: [{ type: 'text', text: '/' }]
    });
    expect(ed2.commands.undo()).toBe(true);
    expect(ed2.getJSON().content).toHaveLength(2);
    ed2.destroy();

    ed.destroy();
  });

  it('deletes blocks including the only block safely in one undo step', () => {
    const ed = createEditor([
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Only' }] }
    ]);
    expect(deleteBlockAt(ed, 0)).toBe(true);
    expect(stripDefaultNotebookAttrs(ed.getJSON() as ProseMirrorDoc).content).toEqual([
      { type: 'paragraph' }
    ]);

    expect(ed.commands.undo()).toBe(true);
    expect(ed.getJSON().content?.[0]).toMatchObject({
      type: 'heading',
      attrs: { level: 1 }
    });

    ed.destroy();
  });

  it('duplicates lists, tables, and code blocks in one undo step', () => {
    const ed = createEditor([
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cell' }] }]
              }
            ]
          }
        ]
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'End' }] }
    ]);

    expect(duplicateBlockAt(ed, 0)).toBe(true);
    expect(ed.getJSON().content?.map(n => n.type)).toEqual(['table', 'table', 'paragraph']);

    expect(ed.commands.undo()).toBe(true);
    expect(ed.getJSON().content?.map(n => n.type)).toEqual(['table', 'paragraph']);

    ed.destroy();
  });

  it('turns paragraphs, lists, quotes, and code blocks into every target kind in one undo step', () => {
    const targets: BlockTurnIntoKind[] = [
      'h1',
      'h2',
      'h3',
      'bulletList',
      'orderedList',
      'taskList',
      'blockquote',
      'codeBlock',
      'paragraph'
    ];

    const ed = createEditor([
      { type: 'paragraph', content: [{ type: 'text', text: 'Convert me' }] },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'T' }] }]
              }
            ]
          }
        ]
      }
    ]);

    const tablePos = ed.state.doc.firstChild!.nodeSize;
    expect(canTurnBlockInto(ed.state.doc.firstChild)).toBe(true);
    expect(canTurnBlockInto(ed.state.doc.lastChild)).toBe(false);
    expect(turnBlockInto(ed, tablePos, 'paragraph')).toBe(false);

    for (const kind of targets) {
      expect(turnBlockInto(ed, 0, kind)).toBe(true);
      expect(ed.state.doc.firstChild?.textContent).toContain('Convert me');
      expect(ed.commands.undo()).toBe(true);
      expect(ed.state.doc.firstChild?.type.name).toBe('paragraph');
    }

    ed.destroy();
  });

  it('preserves link URLs and nested Markdown structure when converting to codeBlock', () => {
    const ed = createEditor([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'See ' },
          {
            type: 'text',
            text: 'Docs',
            marks: [{ type: 'link', attrs: { href: 'https://darang.dev/docs' } }]
          }
        ]
      },
      {
        type: 'taskList',
        content: [
          {
            type: 'taskItem',
            attrs: { checked: false },
            content: [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: 'Task link',
                    marks: [{ type: 'link', attrs: { href: 'https://example.com/task' } }]
                  }
                ]
              },
              {
                type: 'taskList',
                content: [
                  {
                    type: 'taskItem',
                    attrs: { checked: true },
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Subtask' }] }]
                  }
                ]
              }
            ]
          }
        ]
      }
    ]);

    expect(turnBlockInto(ed, 0, 'codeBlock')).toBe(true);
    expect(ed.state.doc.firstChild?.type.name).toBe('codeBlock');
    expect(ed.state.doc.firstChild?.textContent).toContain('[Docs](https://darang.dev/docs)');

    const taskPos = ed.state.doc.firstChild!.nodeSize;
    expect(turnBlockInto(ed, taskPos, 'codeBlock')).toBe(true);
    const codeNode = ed.state.doc.child(1);
    expect(codeNode.type.name).toBe('codeBlock');
    expect(codeNode.textContent).toContain('[Task link](https://example.com/task)');
    expect(codeNode.textContent).toContain('Subtask');
    expect(codeNode.textContent).toMatch(/\[x\]/i);

    ed.destroy();
  });

  it('keeps nesting when turning nested task lists and blockquotes into container targets, and never drops links, images, tables, or code', () => {
    const nestedTaskWithMedia = {
      type: 'taskList',
      content: [
        {
          type: 'taskItem',
          attrs: { checked: false },
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'Parent',
                  marks: [{ type: 'link', attrs: { href: 'https://example.com/p' } }]
                }
              ]
            },
            {
              type: 'image',
              attrs: { src: 'https://example.com/pic.png', alt: 'Pic' }
            },
            {
              type: 'codeBlock',
              attrs: { language: 'sql' },
              content: [{ type: 'text', text: 'SELECT 42;' }]
            },
            {
              type: 'taskList',
              content: [
                {
                  type: 'taskItem',
                  attrs: { checked: true },
                  content: [
                    { type: 'paragraph', content: [{ type: 'text', text: 'Nested child' }] }
                  ]
                }
              ]
            }
          ]
        }
      ]
    };

    // Nested taskList -> bulletList keeps nesting, link, image, and codeBlock
    const edList = createEditor([nestedTaskWithMedia]);
    expect(turnBlockInto(edList, 0, 'bulletList')).toBe(true);
    const bulletJson = edList.getJSON().content?.[0] as JSONContent | undefined;
    expect(bulletJson?.type).toBe('bulletList');
    const outerItem = bulletJson?.content?.[0] as JSONContent | undefined;
    expect(outerItem?.content?.some(n => n.type === 'bulletList')).toBe(true);
    expect(outerItem?.content?.some(n => n.type === 'image')).toBe(true);
    expect(outerItem?.content?.some(n => n.type === 'codeBlock')).toBe(true);
    expect(JSON.stringify(bulletJson)).toContain('https://example.com/p');
    expect(edList.commands.undo()).toBe(true);
    expect(edList.getJSON().content?.[0]?.type).toBe('taskList');
    edList.destroy();

    // Nested taskList -> blockquote keeps taskList nesting, link, image, and codeBlock
    const edQuote = createEditor([nestedTaskWithMedia]);
    expect(turnBlockInto(edQuote, 0, 'blockquote')).toBe(true);
    const quoteJson = edQuote.getJSON().content?.[0];
    expect(quoteJson?.type).toBe('blockquote');
    expect(quoteJson?.content?.[0]?.type).toBe('taskList');
    expect(JSON.stringify(quoteJson)).toContain('https://example.com/pic.png');
    expect(JSON.stringify(quoteJson)).toContain('SELECT 42;');
    edQuote.destroy();

    // Nested taskList -> paragraph preserves link, image, and codeBlock without dropping them
    const edPara = createEditor([nestedTaskWithMedia]);
    expect(turnBlockInto(edPara, 0, 'paragraph')).toBe(true);
    const paraNodes = edPara.getJSON().content ?? [];
    expect(paraNodes.some(n => n.type === 'image')).toBe(true);
    expect(paraNodes.some(n => n.type === 'codeBlock')).toBe(true);
    expect(JSON.stringify(paraNodes)).toContain('https://example.com/p');
    expect(JSON.stringify(paraNodes)).toContain('Nested child');
    edPara.destroy();

    // Blockquote containing nested taskList, image, table, and codeBlock -> paragraph & taskList
    const quoteWithEverything = {
      type: 'blockquote',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Quoted intro' }] },
        nestedTaskWithMedia,
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ColA' }] }]
                }
              ]
            }
          ]
        }
      ]
    };

    const edQuoteToPara = createEditor([quoteWithEverything]);
    expect(turnBlockInto(edQuoteToPara, 0, 'paragraph')).toBe(true);
    const unwrapped = edQuoteToPara.getJSON().content ?? [];
    expect(unwrapped.some(n => n.type === 'taskList')).toBe(true);
    expect(unwrapped.some(n => n.type === 'table')).toBe(true);
    expect(JSON.stringify(unwrapped)).toContain('"type":"image"');
    expect(JSON.stringify(unwrapped)).toContain('"type":"codeBlock"');
    expect(JSON.stringify(unwrapped)).toContain('https://example.com/pic.png');
    expect(JSON.stringify(unwrapped)).toContain('SELECT 42;');
    edQuoteToPara.destroy();

    const edQuoteToList = createEditor([quoteWithEverything]);
    expect(turnBlockInto(edQuoteToList, 0, 'orderedList')).toBe(true);
    const orderedJson = edQuoteToList.getJSON().content ?? [];
    expect(orderedJson.some(n => n.type === 'orderedList')).toBe(true);
    expect(JSON.stringify(orderedJson)).toContain('Nested child');
    expect(JSON.stringify(orderedJson)).toContain('https://example.com/pic.png');
    expect(JSON.stringify(orderedJson)).toContain('ColA');
    expect(JSON.stringify(orderedJson)).toContain('SELECT 42;');
    edQuoteToList.destroy();
  });

  it('R-01: Turn into, Duplicate, Delete, and + block actions within 500ms of typing are each their own undo step', () => {
    const typeAndCommit = (ed: Editor, text: string) => {
      ed.view.dispatch(ed.state.tr.insertText(text, ed.state.doc.content.size - 1));
    };

    // 1. Turn into immediately after typing
    const edTurn = createEditor([{ type: 'paragraph' }]);
    typeAndCommit(edTurn, 'Typed text');
    expect(turnBlockInto(edTurn, 0, 'h1')).toBe(true);
    expect(edTurn.state.doc.firstChild?.type.name).toBe('heading');

    expect(edTurn.commands.undo()).toBe(true);
    expect(edTurn.state.doc.firstChild?.type.name).toBe('paragraph');
    expect(edTurn.state.doc.textContent).toBe('Typed text');

    expect(edTurn.commands.undo()).toBe(true);
    expect(edTurn.state.doc.textContent).toBe('');
    edTurn.destroy();

    // 2. Typing immediately after Turn into also does not merge into Turn into
    const edTurnThenType = createEditor([
      { type: 'paragraph', content: [{ type: 'text', text: 'Before' }] }
    ]);
    expect(turnBlockInto(edTurnThenType, 0, 'h2')).toBe(true);
    typeAndCommit(edTurnThenType, ' After');
    expect(edTurnThenType.state.doc.textContent).toBe('Before After');
    expect(edTurnThenType.commands.undo()).toBe(true);
    expect(edTurnThenType.state.doc.firstChild?.type.name).toBe('heading');
    expect(edTurnThenType.state.doc.textContent).toBe('Before');
    expect(edTurnThenType.commands.undo()).toBe(true);
    expect(edTurnThenType.state.doc.firstChild?.type.name).toBe('paragraph');
    edTurnThenType.destroy();

    // 3. Duplicate immediately after typing
    const edDup = createEditor([{ type: 'paragraph' }]);
    typeAndCommit(edDup, 'Dup me');
    expect(duplicateBlockAt(edDup, 0)).toBe(true);
    expect(edDup.getJSON().content).toHaveLength(2);
    expect(edDup.commands.undo()).toBe(true);
    expect(edDup.getJSON().content).toHaveLength(1);
    expect(edDup.state.doc.textContent).toBe('Dup me');
    edDup.destroy();

    // 4. Delete immediately after typing
    const edDel = createEditor([
      { type: 'paragraph', content: [{ type: 'text', text: 'Keep' }] },
      { type: 'paragraph' }
    ]);
    edDel.view.dispatch(edDel.state.tr.insertText('Remove me', edDel.state.doc.content.size - 1));
    const secondPos = edDel.state.doc.firstChild!.nodeSize;
    expect(deleteBlockAt(edDel, secondPos)).toBe(true);
    expect(edDel.getJSON().content).toHaveLength(1);
    expect(edDel.commands.undo()).toBe(true);
    expect(edDel.getJSON().content).toHaveLength(2);
    expect(edDel.state.doc.lastChild?.textContent).toBe('Remove me');
    edDel.destroy();

    // 5. Add block below (+) immediately after typing
    const edAdd = createEditor([{ type: 'paragraph' }]);
    typeAndCommit(edAdd, 'First');
    expect(insertEmptyBlockAndOpenSlashMenu(edAdd, 0)).toBe(true);
    expect(edAdd.getJSON().content).toHaveLength(2);
    expect(edAdd.commands.undo()).toBe(true);
    expect(edAdd.getJSON().content).toHaveLength(1);
    expect(edAdd.state.doc.textContent).toBe('First');
    edAdd.destroy();
  });

  it('converts every list type and nested blockquote into every Turn into target from both block and selection actions in one undo step', () => {
    const allTargets: BlockTurnIntoKind[] = [
      'paragraph',
      'h1',
      'h2',
      'h3',
      'bulletList',
      'orderedList',
      'taskList',
      'blockquote',
      'codeBlock'
    ];

    const listFixtures = [
      {
        name: 'bulletList',
        node: {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    {
                      type: 'text',
                      text: 'ParentItem',
                      marks: [{ type: 'link', attrs: { href: 'https://example.com/b' } }]
                    }
                  ]
                },
                {
                  type: 'bulletList',
                  content: [
                    {
                      type: 'listItem',
                      content: [
                        { type: 'paragraph', content: [{ type: 'text', text: 'NestedItem' }] }
                      ]
                    }
                  ]
                }
              ]
            },
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'SecondItem' }] }]
            }
          ]
        }
      },
      {
        name: 'orderedList',
        node: {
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
                      text: 'ParentItem',
                      marks: [{ type: 'link', attrs: { href: 'https://example.com/o' } }]
                    }
                  ]
                },
                {
                  type: 'orderedList',
                  content: [
                    {
                      type: 'listItem',
                      content: [
                        { type: 'paragraph', content: [{ type: 'text', text: 'NestedItem' }] }
                      ]
                    }
                  ]
                }
              ]
            },
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'SecondItem' }] }]
            }
          ]
        }
      },
      {
        name: 'taskList',
        node: {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [
                {
                  type: 'paragraph',
                  content: [
                    {
                      type: 'text',
                      text: 'ParentItem',
                      marks: [{ type: 'link', attrs: { href: 'https://example.com/t' } }]
                    }
                  ]
                },
                {
                  type: 'taskList',
                  content: [
                    {
                      type: 'taskItem',
                      attrs: { checked: true },
                      content: [
                        { type: 'paragraph', content: [{ type: 'text', text: 'NestedItem' }] }
                      ]
                    }
                  ]
                }
              ]
            },
            {
              type: 'taskItem',
              attrs: { checked: true },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'SecondItem' }] }]
            }
          ]
        }
      }
    ] as const;

    for (const fixture of listFixtures) {
      for (const target of allTargets) {
        for (const via of ['block', 'selection'] as const) {
          const ed = createEditor([fixture.node]);
          if (via === 'block') {
            expect(turnBlockInto(ed, 0, target)).toBe(true);
          } else {
            ed.commands.setTextSelection({ from: 3, to: 9 });
            expect(turnSelectionInto(ed, target)).toBe(true);
          }

          const json = ed.getJSON();
          const serialized = JSON.stringify(json);
          expect(serialized).toContain('ParentItem');
          expect(serialized).toContain('NestedItem');
          expect(serialized).toContain('SecondItem');
          expect(serialized).toContain('https://example.com/');

          if (target === 'blockquote') {
            expect(json.content?.[0]?.type).toBe('blockquote');
            expect(json.content?.[0]?.content?.[0]?.type).toBe(fixture.name);
          } else if (target === 'bulletList' || target === 'orderedList' || target === 'taskList') {
            expect(json.content?.[0]?.type).toBe(target);
            expect(JSON.stringify(json.content?.[0]?.content?.[0])).toContain(`"type":"${target}"`);
          } else if (target === 'codeBlock') {
            expect(json.content?.[0]?.type).toBe('codeBlock');
          } else if (target === 'paragraph') {
            expect(json.content?.[0]?.type).toBe('paragraph');
            expect(json.content).toHaveLength(3);
          } else {
            expect(json.content?.[0]?.type).toBe('heading');
            expect(json.content).toHaveLength(3);
          }

          expect(ed.commands.undo()).toBe(true);
          expect(ed.getJSON().content?.[0]?.type).toBe(fixture.name);
          ed.destroy();
        }
      }
    }

    // Multi-block selection + inside table cell selection
    const edMulti = createEditor([
      { type: 'paragraph', content: [{ type: 'text', text: 'Intro' }] },
      listFixtures[2].node
    ]);
    const secondBlockOffset = edMulti.state.doc.firstChild!.nodeSize + 4;
    edMulti.commands.setTextSelection({ from: 2, to: secondBlockOffset });
    expect(turnSelectionInto(edMulti, 'blockquote')).toBe(true);
    expect(edMulti.getJSON().content).toHaveLength(1);
    expect(edMulti.getJSON().content?.[0]?.type).toBe('blockquote');
    expect(edMulti.state.doc.textContent).toContain('Intro');
    expect(edMulti.state.doc.textContent).toContain('ParentItem');
    expect(edMulti.commands.undo()).toBe(true);
    expect(edMulti.getJSON().content).toHaveLength(2);
    edMulti.destroy();

    const edTable = createEditor([
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [listFixtures[2].node]
              },
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Other' }] }]
              }
            ]
          }
        ]
      }
    ]);
    edTable.commands.setTextSelection({ from: 6, to: 12 });
    expect(turnSelectionInto(edTable, 'blockquote')).toBe(true);
    expect(edTable.getJSON().content?.[0]?.type).toBe('table');
    expect(JSON.stringify(edTable.getJSON())).toContain('"type":"blockquote"');
    expect(edTable.commands.undo()).toBe(true);
    expect(JSON.stringify(edTable.getJSON())).not.toContain('"type":"blockquote"');

    // Cross-cell selection refuses without destroying the table
    edTable.commands.setTextSelection({ from: 6, to: edTable.state.doc.content.size - 4 });
    expect(turnSelectionInto(edTable, 'h1')).toBe(false);
    expect(edTable.getJSON().content?.[0]?.type).toBe('table');
    edTable.destroy();
  });

  it('sets and clears block text/background colours on colourable blocks (including inside table cells) and rejects table/hr in one undo step', () => {
    clearRecentNoteColors();
    const ed = createEditor([
      { type: 'paragraph' },
      {
        type: 'codeBlock',
        attrs: { language: 'sql' },
        content: [{ type: 'text', text: 'SELECT 1' }]
      },
      { type: 'pageBlock', attrs: { pageId: 'child-1', title: 'Child' } },
      { type: 'horizontalRule' },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cell' }] }]
              }
            ]
          }
        ]
      }
    ]);

    // Typing immediately before setBlockTextColor / setBlockBackground still produces an isolated undo step.
    ed.view.dispatch(ed.state.tr.insertText('Typed ', 1));
    expect(setBlockTextColor(ed, 0, 'blue')).toBe(true);
    expect(setBlockBackground(ed, 0, 'yellow')).toBe(true);
    expect(ed.getJSON().content?.[0]?.attrs).toMatchObject({
      blockTextColor: 'blue',
      blockBackground: 'yellow'
    });
    expect(loadRecentNoteColors()).toEqual([
      { kind: 'background', color: 'yellow' },
      { kind: 'text', color: 'blue' }
    ]);

    expect(ed.commands.undo()).toBe(true);
    expect(ed.getJSON().content?.[0]?.attrs).toMatchObject({
      blockTextColor: 'blue',
      blockBackground: null
    });
    expect(ed.commands.undo()).toBe(true);
    expect(ed.getJSON().content?.[0]?.attrs).toMatchObject({
      blockTextColor: null,
      blockBackground: null
    });
    expect(ed.state.doc.child(0).textContent).toBe('Typed ');

    // Clear both colours in one undo step
    expect(setBlockTextColor(ed, 0, 'red')).toBe(true);
    expect(setBlockBackground(ed, 0, 'green')).toBe(true);
    expect(clearBlockColors(ed, 0)).toBe(true);
    expect(ed.getJSON().content?.[0]?.attrs).toMatchObject({
      blockTextColor: null,
      blockBackground: null
    });
    expect(ed.commands.undo()).toBe(true);
    expect(ed.getJSON().content?.[0]?.attrs).toMatchObject({
      blockTextColor: 'red',
      blockBackground: 'green'
    });

    // CodeBlock and pageBlock are colourable; horizontalRule and table root are not
    const codePos = ed.state.doc.child(0).nodeSize;
    const pagePos = codePos + ed.state.doc.child(1).nodeSize;
    const hrPos = pagePos + ed.state.doc.child(2).nodeSize;
    const tablePos = hrPos + ed.state.doc.child(3).nodeSize;

    expect(canColorBlock(ed.state.doc.child(1))).toBe(true);
    expect(canColorBlock(ed.state.doc.child(2))).toBe(true);
    expect(canColorBlock(ed.state.doc.child(3))).toBe(false);
    expect(canColorBlock(ed.state.doc.child(4))).toBe(false);

    expect(setBlockBackground(ed, codePos, 'purple')).toBe(true);
    expect(setBlockTextColor(ed, pagePos, 'orange')).toBe(true);
    expect(setBlockBackground(ed, hrPos, 'red')).toBe(false);
    expect(setBlockBackground(ed, tablePos, 'red')).toBe(false);

    // Table cell's inner paragraph IS colourable via enclosing block resolution
    expect(setBlockBackground(ed, tablePos + 4, 'pink')).toBe(true);
    const tableJson = ed.getJSON().content?.[4] as JSONContent | undefined;
    const cellPara = tableJson?.content?.[0]?.content?.[0]?.content?.[0];
    expect(cellPara?.attrs).toMatchObject({ blockBackground: 'pink' });

    ed.destroy();
  });

  it('applies and combines inline textColor and textHighlight marks in isolated undo steps', () => {
    clearRecentNoteColors();
    const ed = createEditor([{ type: 'paragraph', content: [{ type: 'text', text: 'Hello ' }] }]);
    ed.view.dispatch(ed.state.tr.insertText('world', 7));
    ed.commands.setTextSelection({ from: 7, to: 12 });

    expect(applyInlineNoteColor(ed, 'text', 'red')).toBe(true);
    expect(applyInlineNoteColor(ed, 'background', 'yellow')).toBe(true);

    const coloredNode = ed.getJSON().content?.[0]?.content?.[1];
    expect(coloredNode?.marks).toEqual([
      { type: 'textColor', attrs: { color: 'red' } },
      { type: 'textHighlight', attrs: { color: 'yellow' } }
    ]);

    expect(ed.commands.undo()).toBe(true);
    expect(ed.getJSON().content?.[0]?.content?.[1]?.marks).toEqual([
      { type: 'textColor', attrs: { color: 'red' } }
    ]);

    expect(ed.commands.undo()).toBe(true);
    expect(ed.getJSON().content?.[0]?.content?.[1]?.marks).toBeUndefined();
    expect(ed.state.doc.textContent).toBe('Hello world');

    ed.destroy();
  });

  it('preserves blockTextColor and blockBackground across every Turn into conversion and round-trips cleanly', () => {
    const targets: BlockTurnIntoKind[] = [
      'h1',
      'h2',
      'h3',
      'bulletList',
      'orderedList',
      'taskList',
      'blockquote',
      'codeBlock',
      'paragraph'
    ];

    const ed = createEditor([
      {
        type: 'paragraph',
        attrs: { blockTextColor: 'blue', blockBackground: 'yellow' },
        content: [{ type: 'text', text: 'Coloured block' }]
      }
    ]);

    for (const kind of targets) {
      expect(turnBlockInto(ed, 0, kind)).toBe(true);
      expect(ed.getJSON().content?.[0]?.attrs).toMatchObject({
        blockTextColor: 'blue',
        blockBackground: 'yellow'
      });
      // Chaining another Turn into (e.g. blockquote -> paragraph, codeBlock -> h2) keeps colours too
    }
    expect(ed.getJSON().content?.[0]?.type).toBe('paragraph');
    expect(ed.getJSON().content?.[0]?.attrs).toMatchObject({
      blockTextColor: 'blue',
      blockBackground: 'yellow'
    });

    // Multi-block Turn into via turnSelectionInto preserves colours on unwrapped blocks and codeBlock
    const edMulti = createEditor([
      {
        type: 'paragraph',
        attrs: { blockTextColor: 'red', blockBackground: 'gray' },
        content: [{ type: 'text', text: 'Line 1' }]
      },
      {
        type: 'paragraph',
        attrs: { blockTextColor: 'green', blockBackground: 'pink' },
        content: [{ type: 'text', text: 'Line 2' }]
      }
    ]);
    edMulti.commands.setTextSelection({ from: 2, to: 12 });
    expect(turnSelectionInto(edMulti, 'h2')).toBe(true);
    expect(edMulti.getJSON().content?.[0]?.attrs).toMatchObject({
      level: 2,
      blockTextColor: 'red',
      blockBackground: 'gray'
    });
    expect(edMulti.getJSON().content?.[1]?.attrs).toMatchObject({
      level: 2,
      blockTextColor: 'green',
      blockBackground: 'pink'
    });

    ed.destroy();
    edMulti.destroy();
  });

  it('does not convert an untouched trailing block when selection ends at offset 0 of that block', () => {
    const ed = createEditor([
      { type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Second' }] }
    ]);
    // Selection from start of "First" (1) to offset 0 of "Second" (8)
    ed.commands.setTextSelection({ from: 1, to: 8 });
    expect(turnSelectionInto(ed, 'h1')).toBe(true);
    expect(ed.getJSON().content?.[0]?.type).toBe('heading');
    expect(ed.getJSON().content?.[1]?.type).toBe('paragraph');

    // Selection that enters a trailing blockquote at offset 0 of its first paragraph also skips it
    const edQuote = createEditor([
      { type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
      {
        type: 'blockquote',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Quoted' }] }]
      }
    ]);
    edQuote.commands.setTextSelection({ from: 1, to: 9 });
    expect(turnSelectionInto(edQuote, 'h2')).toBe(true);
    expect(edQuote.getJSON().content?.[0]?.type).toBe('heading');
    expect(edQuote.getJSON().content?.[1]?.type).toBe('blockquote');

    // When at least one char of Second is selected (from: 1, to: 9), both convert
    ed.commands.undo();
    ed.commands.setTextSelection({ from: 1, to: 9 });
    expect(turnSelectionInto(ed, 'h1')).toBe(true);
    expect(ed.getJSON().content?.[0]?.type).toBe('heading');
    expect(ed.getJSON().content?.[1]?.type).toBe('heading');

    ed.destroy();
    edQuote.destroy();
  });

  it('preserves block colours on the blockquote wrapper in multi-block Turn into -> Quote', () => {
    const ed = createEditor([
      {
        type: 'blockquote',
        attrs: { blockBackground: 'blue' },
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Quoted' }] }]
      },
      {
        type: 'paragraph',
        attrs: { blockBackground: 'green' },
        content: [{ type: 'text', text: 'Second' }]
      }
    ]);
    ed.commands.setTextSelection({ from: 2, to: 14 });
    expect(turnSelectionInto(ed, 'blockquote')).toBe(true);
    const quote = ed.getJSON().content?.[0];
    expect(quote?.type).toBe('blockquote');
    expect(quote?.attrs).toMatchObject({ blockBackground: 'blue' });
    expect(quote?.content?.[1]).toMatchObject({ attrs: { blockBackground: 'green' } });
    ed.destroy();
  });
});
