import { Extension, type AnyExtension, type Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import {
  applyInlineNoteColor,
  canColorBlock,
  setBlockBackground,
  setBlockTextColor
} from '@ext/notebook/renderer/blockActions';
import { getLastUsedNoteColor } from '@ext/notebook/renderer/noteColorHistory';
import type { NotebookEditorExtensionsOptions } from '@ext/notebook/renderer/notebookEditorExtensions';

/** Reapply the most recently used text or background colour to the current selection or block. */
export function repeatLastNoteColor(editor: Editor): boolean {
  if (!editor.isEditable || editor.isDestroyed || editor.view.composing) return false;
  const last = getLastUsedNoteColor();
  if (!last) return false;

  const { selection } = editor.state;
  if (selection instanceof NodeSelection) {
    if (!canColorBlock(selection.node)) return false;
    return last.kind === 'text'
      ? setBlockTextColor(editor, selection.from, last.color)
      : setBlockBackground(editor, selection.from, last.color);
  }

  if (
    !selection.empty &&
    !editor.isActive('codeBlock') &&
    editor.state.doc.textBetween(selection.from, selection.to).length > 0
  ) {
    return applyInlineNoteColor(editor, last.kind, last.color);
  }

  return last.kind === 'text'
    ? setBlockTextColor(editor, selection.from, last.color)
    : setBlockBackground(editor, selection.from, last.color);
}

const NotebookColorShortcuts = Extension.create({
  name: 'notebookColorShortcuts',
  addKeyboardShortcuts() {
    return {
      'Mod-Shift-h': ({ editor }) => repeatLastNoteColor(editor),
      'Mod-Shift-H': ({ editor }) => repeatLastNoteColor(editor)
    };
  }
});

/** Colour editor extensions (`Ctrl/Cmd+Shift+H` repeat last colour). */
export function createNotebookColorEditorExtensions(
  _options: NotebookEditorExtensionsOptions
): AnyExtension[] {
  return [NotebookColorShortcuts];
}
