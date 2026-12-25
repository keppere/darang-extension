import type { Editor } from '@tiptap/core';
import { listNotebookBlocks } from '@host/renderer/notebookBlocks';
import { EXTENSION_BLOCK_NODE } from '@ext/notebook/renderer/extensionBlocks';
import { matchSlashCommands, type SlashCommandItem } from '@ext/notebook/renderer/SlashMenu';

/** The blocks installed extensions add, as they are now. Not in a table, whose cells are too narrow for one. */
export function filterExtensionBlockCommands(
  query: string,
  editor?: Editor | null
): SlashCommandItem[] {
  if (editor?.isActive('table')) return [];
  return matchSlashCommands(
    listNotebookBlocks().map(block => ({
      id: block.id,
      title: block.title,
      description: block.description,
      keywords: [...block.keywords],
      icon: block.icon(),
      command: (target, range) => {
        target
          .chain()
          .focus()
          .deleteRange(range)
          .insertContent({ type: EXTENSION_BLOCK_NODE, attrs: { kind: block.id, text: '{}' } })
          .command(({ tr, state }) => {
            // Else there is no line to go on writing in.
            if (tr.doc.lastChild?.type.name === EXTENSION_BLOCK_NODE) {
              tr.insert(tr.doc.content.size, state.schema.nodes.paragraph.create());
            }
            return true;
          })
          .run();
      }
    })),
    query
  );
}
