// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/core';

vi.hoisted(() => {
  const w = globalThis as unknown as { window: Record<string, unknown> };
  w.window.electron = new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) });
});

import { createNotebookEditorExtensions } from '@ext/notebook/renderer/notebookEditorExtensions';

let editor: Editor;
const onBlockedPagePaste = vi.fn();

function open(content: JSONContent[] = [{ type: 'paragraph' }]) {
  editor = new Editor({
    extensions: createNotebookEditorExtensions({ onBlockedPagePaste }),
    content: { type: 'doc', content }
  });
  editor.commands.focus('end');
}

function type(text: string) {
  for (const char of text) {
    const { view } = editor;
    const { from, to } = view.state.selection;
    const isHandled = view.someProp('handleTextInput', handle =>
      handle(view, from, to, char, () => view.state.tr.insertText(char, from, to))
    );
    if (!isHandled) view.dispatch(view.state.tr.insertText(char, from, to));
  }
}

function paste(html: string, files: File[] = []) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { files, getData: (kind: string) => (kind === 'text/html' ? html : '') }
  });
  editor.view.dom.dispatchEvent(event);
}

const images = () => {
  const found: string[] = [];
  editor.state.doc.descendants(node => {
    if (node.type.name === 'image') found.push(node.attrs.src as string);
  });
  return found;
};

afterEach(() => {
  editor.destroy();
  onBlockedPagePaste.mockClear();
});

describe('images in a notebook', () => {
  it('takes a typed one from the web only', () => {
    open();
    type(
      '![a](data:image/png;base64,AAAA) ![b](javascript:alert(1)) ![c](https://example.com/c.png)'
    );
    expect(images()).toEqual(['https://example.com/c.png']);
    expect(editor.getText()).toContain('![a](data:image/png;base64,AAAA)');
  });

  it('takes a pasted one from the web only', () => {
    open();
    paste(
      '<p>x</p><img src="javascript:alert(1)"><img src="x"><img src="data:image/png;base64,AAAA"><img src="https://example.com/c.png">'
    );
    expect(images()).toEqual(['https://example.com/c.png']);
  });

  it.each([
    ['![x](https://example.com/a.png "my title")', ['https://example.com/a.png']],
    ["![x](https://example.com/a.png 'mine')", ['https://example.com/a.png']],
    ['![x](https://example.com/a_(b).png)', ['https://example.com/a_(b).png']],
    ['![x](https:not-a-url)', []],
    ['![x](https://example.com/a.png "mine\')', []]
  ])('typed: %s', (typed, expected) => {
    open();
    type(typed);
    expect(images()).toEqual(expected);
  });

  it.each(['"my title"', "'my title'"])('keeps the typed title %s', title => {
    open();
    type(`![x](https://example.com/a.png ${title})`);
    expect(JSON.stringify(editor.getJSON())).toContain('"title":"my title"');
  });

  it('says why a pasted image does not appear', () => {
    open();
    paste('', [new File(['x'], 'a.png', { type: 'image/png' })]);
    paste('<img src="data:image/png;base64,AAAA">');
    expect(onBlockedPagePaste).toHaveBeenCalledTimes(2);
    expect(onBlockedPagePaste.mock.calls[0][0]).toMatch(/^An image cannot be pasted/);
  });
});

describe('typing and pasting text', () => {
  it('ticks the box of a task that has one', () => {
    open();
    type('- ');
    type('[ ] ');
    type('[x] done');
    const [list] = editor.getJSON().content ?? [];
    expect(list).toMatchObject({
      type: 'taskList',
      content: [{ type: 'taskItem', attrs: { checked: true } }]
    });
    expect(editor.getText().trim()).toBe('done');
  });

  it('does not highlight all the text of a page that has a background', () => {
    open();
    paste('<div style="background: red"><p>one</p><p><b>two</b></p></div>');
    expect(JSON.stringify(editor.getJSON())).not.toContain('textHighlight');
  });
});
