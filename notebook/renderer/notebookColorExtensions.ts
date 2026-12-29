import { Extension, Mark, mergeAttributes, type Attributes } from '@tiptap/core';
import {
  isNoteColorId,
  resolveNoteColorFromCss,
  type NoteColorId
} from '@ext/notebook/renderer/noteColors';

export const NOTE_COLOR_BLOCK_TYPES = [
  'paragraph',
  'heading',
  'blockquote',
  'bulletList',
  'orderedList',
  'taskList',
  'codeBlock',
  'pageBlock',
  'pageLink'
] as const;

const BLOCK_COLOR_ELEMENT_SELECTOR =
  'p, h1, h2, h3, h4, h5, h6, blockquote, ul, ol, pre, div[data-type="page-block"], div[data-type="page-link"]';

function validateRequiredColorAttr(value: unknown): void {
  if (!isNoteColorId(value)) {
    throw new Error(`Invalid notebook colour id: ${String(value)}`);
  }
}

function validateOptionalColorAttr(value: unknown): void {
  if (value !== null && value !== undefined && !isNoteColorId(value)) {
    throw new Error(`Invalid notebook block colour id: ${String(value)}`);
  }
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    notebookColors: {
      setNotebookTextColor: (color: NoteColorId) => ReturnType;
      unsetNotebookTextColor: () => ReturnType;
      setNotebookTextHighlight: (color: NoteColorId) => ReturnType;
      unsetNotebookTextHighlight: () => ReturnType;
      setNotebookBlockTextColor: (color: NoteColorId | null) => ReturnType;
      setNotebookBlockBackground: (color: NoteColorId | null) => ReturnType;
    };
  }
}

/** Inline text foreground colour mark (`<span data-note-color="id">`). */
export const NotebookTextColor = Mark.create({
  name: 'textColor',
  priority: 200,

  addAttributes() {
    return {
      color: {
        isRequired: true,
        validate: validateRequiredColorAttr,
        parseHTML: element => {
          const attr = element.getAttribute('data-note-color');
          return isNoteColorId(attr) ? attr : null;
        },
        renderHTML: attributes => ({
          'data-note-color': attributes.color
        })
      }
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-note-color]',
        priority: 2000,
        consuming: false,
        getAttrs: element => {
          const attr = element.getAttribute('data-note-color');
          return isNoteColorId(attr) ? { color: attr } : false;
        }
      },
      {
        tag: '[style]',
        priority: 1990,
        consuming: false,
        getAttrs: element => {
          if (element.hasAttribute('data-note-color')) return false;
          if (element.matches(BLOCK_COLOR_ELEMENT_SELECTOR)) return false;
          const color = resolveNoteColorFromCss(element.style?.color);
          return color ? { color } : false;
        }
      }
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setNotebookTextColor:
        color =>
        ({ commands }) => {
          if (!isNoteColorId(color)) return false;
          return commands.setMark(this.name, { color });
        },
      unsetNotebookTextColor:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name)
    };
  }
});

/** Inline text background highlight mark (`<mark data-note-bg="id">`). */
export const NotebookTextHighlight = Mark.create({
  name: 'textHighlight',
  priority: 190,

  addAttributes() {
    return {
      color: {
        isRequired: true,
        validate: validateRequiredColorAttr,
        parseHTML: element => {
          const attr = element.getAttribute('data-note-bg');
          return isNoteColorId(attr) ? attr : null;
        },
        renderHTML: attributes => ({
          'data-note-bg': attributes.color
        })
      }
    };
  },

  parseHTML() {
    return [
      {
        tag: 'mark[data-note-bg]',
        priority: 2000,
        consuming: false,
        getAttrs: element => {
          const attr = element.getAttribute('data-note-bg');
          return isNoteColorId(attr) ? { color: attr } : false;
        }
      },
      {
        tag: 'mark:not([data-note-bg])',
        priority: 1980,
        consuming: false,
        getAttrs: element => {
          const bg = element.style?.backgroundColor?.trim();
          if (bg) {
            const color = resolveNoteColorFromCss(bg);
            return color ? { color } : false;
          }
          return { color: 'yellow' };
        }
      },
      {
        tag: '[style]',
        priority: 1980,
        consuming: false,
        getAttrs: element => {
          if (element.tagName === 'MARK' || element.matches(BLOCK_COLOR_ELEMENT_SELECTOR)) {
            return false;
          }
          // The background of a page or a box is not a highlight of all the text in it.
          if (element.querySelector(`${BLOCK_COLOR_ELEMENT_SELECTOR}, div, table`)) return false;
          const color = resolveNoteColorFromCss(element.style?.backgroundColor);
          return color ? { color } : false;
        }
      }
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['mark', mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setNotebookTextHighlight:
        color =>
        ({ commands }) => {
          if (!isNoteColorId(color)) return false;
          return commands.setMark(this.name, { color });
        },
      unsetNotebookTextHighlight:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name)
    };
  }
});

function updateSelectedBlockAttr(
  attr: 'blockTextColor' | 'blockBackground',
  color: NoteColorId | null
) {
  return ({
    commands
  }: {
    commands: { updateAttributes: (t: string, a: Record<string, unknown>) => boolean };
  }) => {
    if (color !== null && !isNoteColorId(color)) return false;
    let updated = false;
    for (const typeName of NOTE_COLOR_BLOCK_TYPES) {
      if (commands.updateAttributes(typeName, { [attr]: color })) {
        updated = true;
      }
    }
    return updated;
  };
}

export const BLOCK_COLOR_ATTRIBUTES: Attributes = {
  blockTextColor: {
    default: null,
    validate: validateOptionalColorAttr,
    parseHTML: element => {
      const attr = element.getAttribute('data-note-block-color');
      if (attr !== null) return isNoteColorId(attr) ? attr : null;
      return resolveNoteColorFromCss(element.style?.color);
    },
    renderHTML: attributes =>
      isNoteColorId(attributes.blockTextColor)
        ? { 'data-note-block-color': attributes.blockTextColor }
        : {}
  },
  blockBackground: {
    default: null,
    validate: validateOptionalColorAttr,
    parseHTML: element => {
      const attr = element.getAttribute('data-note-block-bg');
      if (attr !== null) return isNoteColorId(attr) ? attr : null;
      return resolveNoteColorFromCss(element.style?.backgroundColor);
    },
    renderHTML: attributes =>
      isNoteColorId(attributes.blockBackground)
        ? { 'data-note-block-bg': attributes.blockBackground }
        : {}
  }
};

/**
 * Global block colour attributes (`blockTextColor`, `blockBackground`) attached to
 * all colourable notebook block types (excludes `table` and `horizontalRule`).
 */
export const NotebookBlockColors = Extension.create({
  name: 'notebookBlockColors',

  addGlobalAttributes() {
    return [
      {
        types: [...NOTE_COLOR_BLOCK_TYPES],
        attributes: BLOCK_COLOR_ATTRIBUTES
      }
    ];
  },

  addCommands() {
    return {
      setNotebookBlockTextColor: color => updateSelectedBlockAttr('blockTextColor', color),
      setNotebookBlockBackground: color => updateSelectedBlockAttr('blockBackground', color)
    };
  }
});
