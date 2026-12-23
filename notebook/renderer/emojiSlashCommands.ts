import { createElement } from 'react';
import type { Editor, Range } from '@tiptap/core';
import { Smile } from 'lucide-react';
import {
  matchSlashCommands,
  resolveCaretAnchorRect,
  type SlashCommandItem
} from '@ext/notebook/renderer/SlashMenu';
import { getNotebookEmojiStorage } from '@ext/notebook/renderer/notebookEmojiExtensions';

export const EMOJI_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  {
    id: 'emoji',
    title: 'Emoji',
    description: 'Insert an emoji from the picker',
    keywords: ['emoji', 'emoticon', 'smiley', 'face', 'reaction'],
    icon: createElement(Smile, { size: 14 }),
    command: (editor: Editor, range: Range) => {
      const anchorRect = resolveCaretAnchorRect(editor, range.from);
      const storage = getNotebookEmojiStorage(editor);
      editor.chain().focus().deleteRange(range).run();
      storage.onOpenEmojiPicker?.(anchorRect, { from: range.from, to: range.from });
    }
  }
];

/** Return matching emoji slash commands. */
export function filterEmojiSlashCommands(
  query: string,
  _editor?: Editor | null
): SlashCommandItem[] {
  return matchSlashCommands(EMOJI_SLASH_COMMANDS, query);
}
