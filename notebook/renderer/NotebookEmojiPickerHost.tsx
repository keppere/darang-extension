import { Suspense, lazy } from 'react';
import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { recordRecentEmoji } from '@ext/notebook/renderer/emojiCatalog';

const LazyEmojiPicker = lazy(() =>
  import('@ext/notebook/renderer/EmojiPicker').then(mod => ({ default: mod.EmojiPicker }))
);

export interface EmojiPickerRequest {
  anchorRect: DOMRect;
  range?: { from: number; to: number };
}

export interface NotebookEmojiPickerHostProps {
  editor: Editor | null;
  pickerRequest: EmojiPickerRequest | null;
  onClose: () => void;
}

export function NotebookEmojiPickerHost({
  editor,
  pickerRequest,
  onClose
}: NotebookEmojiPickerHostProps) {
  if (!editor || !pickerRequest) return null;

  const handleSelect = (emoji: string) => {
    if (!editor.isDestroyed && editor.isEditable) {
      const maxPos = editor.state.doc.content.size;
      const targetRange = pickerRequest.range ?? {
        from: editor.state.selection.from,
        to: editor.state.selection.to
      };
      const from = Math.max(0, Math.min(targetRange.from, maxPos));
      const to = Math.max(from, Math.min(targetRange.to, maxPos));
      editor
        .chain()
        .focus()
        .command(({ tr }) => {
          closeHistory(tr);
          tr.insertText(emoji, from, to).setMeta('isolateHistory', true);
          return true;
        })
        .run();
      recordRecentEmoji(emoji);
    }
    onClose();
  };

  const handleClose = (restoreFocus = false) => {
    onClose();
    if (restoreFocus && !editor.isDestroyed) {
      editor.view.focus();
    }
  };

  return (
    <Suspense fallback={null}>
      <LazyEmojiPicker
        anchorRect={pickerRequest.anchorRect}
        onSelect={handleSelect}
        onClose={handleClose}
      />
    </Suspense>
  );
}
