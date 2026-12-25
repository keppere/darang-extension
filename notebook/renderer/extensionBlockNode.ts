import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { ExtensionBlockView } from '@ext/notebook/renderer/ExtensionBlockView';
import { BLOCK_COLOR_ATTRIBUTES } from '@ext/notebook/renderer/notebookColorExtensions';
import {
  EXTENSION_BLOCK_NODE,
  blockKindOf,
  blockLanguage,
  parseBlockConfig
} from '@ext/notebook/renderer/extensionBlocks';

/** The kind and the text are the block's own words for a clipboard: the same code block as in a saved notebook. */
export const ExtensionBlockNode = Node.create({
  name: EXTENSION_BLOCK_NODE,
  group: 'block',
  atom: true,
  selectable: true,
  // Its controls are dragged in and selected from; the gutter's grip moves it.
  draggable: false,
  isolating: true,

  addAttributes() {
    return {
      ...BLOCK_COLOR_ATTRIBUTES,
      kind: { isRequired: true, rendered: false },
      text: { default: '{}', rendered: false }
    };
  },

  parseHTML() {
    return [
      {
        tag: 'pre',
        priority: 100,
        getAttrs: element => {
          const [code] = element.children;
          // With words beside the code it is somebody's text, and none of it may be lost.
          if (element.childNodes.length !== 1 || code?.tagName !== 'CODE') return false;
          const language = /(?:^|\s)language-(\S+)/.exec(code.className)?.[1];
          const kind = blockKindOf(language);
          const text = code.textContent ?? '';
          return kind && parseBlockConfig(text) ? { kind, text } : false;
        }
      }
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'pre',
      mergeAttributes(HTMLAttributes),
      ['code', { class: `language-${blockLanguage(String(node.attrs.kind))}` }, node.attrs.text]
    ];
  },

  renderText: () => '',

  addNodeView() {
    return ReactNodeViewRenderer(ExtensionBlockView, {
      // Typing, selecting and clicking in the block is the block's; only a drag over it is the notebook's.
      stopEvent: ({ event }) => !/^drag|^drop$/.test(event.type)
    });
  }
});
