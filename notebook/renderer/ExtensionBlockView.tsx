import { useMemo } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { NotebookBlockView } from '@host/renderer/notebookBlocks';
import { parseBlockConfig } from '@ext/notebook/renderer/extensionBlocks';

const textAttr = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** Another extension's block. The notebook only keeps its config. */
export function ExtensionBlockView({ node, editor, selected, updateAttributes }: NodeViewProps) {
  const { text } = node.attrs;
  const config = useMemo(() => parseBlockConfig(String(text)) ?? {}, [text]);
  return (
    <NodeViewWrapper
      contentEditable={false}
      data-testid="notebook-extension-block"
      data-block-kind={textAttr(node.attrs.kind)}
      data-note-block-color={textAttr(node.attrs.blockTextColor)}
      data-note-block-bg={textAttr(node.attrs.blockBackground)}
      className={`bg-bg-surface my-2 rounded border text-sm ${selected ? 'border-accent' : 'border-border'}`}
    >
      <NotebookBlockView
        kind={String(node.attrs.kind)}
        config={config}
        onConfigChange={next => {
          if (editor.isEditable) updateAttributes({ text: JSON.stringify(next) });
        }}
        isEditable={editor.isEditable}
      />
    </NodeViewWrapper>
  );
}
