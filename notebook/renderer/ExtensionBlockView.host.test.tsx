// @vitest-environment happy-dom
import { StrictMode, lazy } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window: Record<string, unknown> };
  w.window.electron = new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) });
});

import type { ProseMirrorDoc } from '@ext/notebook/shared/notebookTypes';
import { toEditorDoc, toStoredDoc } from '@ext/notebook/renderer/extensionBlocks';
import { createNotebookEditorExtensions } from '@ext/notebook/renderer/notebookEditorExtensions';
import { registerNotebookBlock, type NotebookBlockProps } from '@host/renderer/notebookBlocks';

const doc: ProseMirrorDoc = {
  type: 'doc',
  content: [
    {
      type: 'codeBlock',
      attrs: { language: 'darang-block:acme.counter' },
      content: [{ type: 'text', text: '{ "count": 1 }' }]
    },
    { type: 'paragraph' }
  ]
};

let editor: Editor | undefined;
const onUpdate = vi.fn();
function Notebook() {
  const shown = useEditor({
    extensions: createNotebookEditorExtensions(),
    content: toEditorDoc(doc),
    onUpdate,
    // Strict Mode makes two editors, of which one is shown.
    onTransaction: shownNow => {
      editor = shownNow.editor;
    }
  });
  return <EditorContent editor={shown} />;
}
const savedText = () =>
  toStoredDoc(editor?.getJSON() as ProseMirrorDoc).content?.[0]?.content?.[0]?.text;

afterEach(cleanup);

it('shows what is missing, then the block once its extension runs, and edits only what the block changes', async () => {
  render(
    <StrictMode>
      <Notebook />
    </StrictMode>
  );
  expect((await screen.findByTestId('contribution-missing')).textContent).toContain('“Acme”');

  const Counter = lazy(async () => ({
    default: ({ config, onConfigChange }: NotebookBlockProps) => (
      <button onClick={() => onConfigChange({ count: Number(config.count) + 1 })}>
        Count {String(config.count)}
      </button>
    )
  }));
  const registration = await act(async () => ({
    dispose: registerNotebookBlock('acme', {
      id: 'counter',
      title: 'Counter',
      description: 'Counts',
      keywords: [],
      icon: () => null,
      component: Counter
    }).dispose
  }));
  const button = await screen.findByText('Count 1');
  expect(onUpdate).not.toHaveBeenCalled();

  await act(async () => void fireEvent.click(button));
  expect(await screen.findByText('Count 2')).toBeTruthy();
  expect(savedText()).toBe('{"count":2}');

  await act(async () => registration.dispose());
  expect(screen.getByTestId('contribution-missing')).toBeTruthy();
  expect(savedText()).toBe('{"count":2}');
});
