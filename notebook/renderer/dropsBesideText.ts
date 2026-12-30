import type { Editor } from '@tiptap/core';

/** The block at the height `y`, or the last one above it. */
function blockAt(editorDom: HTMLElement, y: number): Element | undefined {
  const blocks = [...editorDom.children].filter(child => child.getBoundingClientRect().height > 0);
  return blocks.find(block => y <= block.getBoundingClientRect().bottom) ?? blocks.at(-1);
}

const RIGHT_TO_LEFT =
  /^[^\p{L}]*[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}]/u;

/**
 * A block is dragged by its handle, which stands beside the text, so it is mostly dropped there too: outside the editor,
 * which would take no notice. The editor gets these events as if they were over the text of the block at that height, at its
 * beginning in the upper half and at its end in the lower one, which is what it goes by.
 */
export function takeDropsBesideText(editor: Editor, scrollerEl: HTMLElement): () => void {
  const passOn = (event: DragEvent) => {
    if (editor.isDestroyed || !editor.view.dragging) return;
    const { dom } = editor.view;
    if (!(event.target instanceof Node) || dom.contains(event.target)) return;
    const block = blockAt(dom, event.clientY);
    if (!block) return;
    const rect = block.getBoundingClientRect();
    event.preventDefault();
    const isUpperHalf = event.clientY < (rect.top + rect.bottom) / 2;
    // The direction of a block follows its first letter, as `unicode-bidi: plaintext` has it.
    const isAtLeft = isUpperHalf !== RIGHT_TO_LEFT.test(block.textContent ?? '');
    dom.dispatchEvent(
      new DragEvent(event.type, {
        cancelable: true,
        clientX: isAtLeft ? rect.left + 1 : rect.right - 1,
        clientY: Math.min(Math.max(event.clientY, rect.top + 1), rect.bottom - 1),
        dataTransfer: event.dataTransfer,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey
      })
    );
  };
  scrollerEl.addEventListener('dragover', passOn);
  scrollerEl.addEventListener('drop', passOn);
  return () => {
    scrollerEl.removeEventListener('dragover', passOn);
    scrollerEl.removeEventListener('drop', passOn);
  };
}
