import { Node, mergeAttributes } from '@tiptap/core';

export interface CreateChildPageResult {
  pageId: string;
  title: string;
}

export interface ChildPageMeta {
  title?: string;
  missing?: boolean;
}

export type PageReferenceNodeName = 'pageBlock' | 'pageLink';

export interface OpenPageOptions {
  newTab?: boolean;
}

export interface PageBlockNodeOptions {
  onOpenChildPage?: (pageId: string, options?: OpenPageOptions) => void;
  onOpenPageLink?: (pageId: string, options?: OpenPageOptions) => void;
  resolveChildPageMeta?: (pageId: string) => ChildPageMeta | undefined;
  onCreateChildPage?: () => Promise<CreateChildPageResult | null>;
}

function escapeMarkdownLinkText(text: string): string {
  return text.replace(/([\\[\]])/g, '\\$1');
}

/** Whether a ProseMirror node type name is a page reference block (`pageBlock` or `pageLink`). */
export function isPageRefNodeTypeName(
  typeName: string | undefined
): typeName is PageReferenceNodeName {
  return typeName === 'pageBlock' || typeName === 'pageLink';
}

function createPageReferenceNode(config: {
  name: PageReferenceNodeName;
  dataType: 'page-block' | 'page-link';
  markdownEmoji: '📄' | '🔗';
}) {
  return Node.create<PageBlockNodeOptions>({
    name: config.name,
    group: 'block',
    atom: true,
    selectable: true,
    draggable: true,
    defining: true,
    isolating: true,

    addOptions() {
      return {
        onOpenChildPage: undefined,
        onOpenPageLink: undefined,
        resolveChildPageMeta: undefined,
        onCreateChildPage: undefined
      };
    },

    addAttributes() {
      return {
        pageId: {
          isRequired: true,
          validate: (value: unknown) => {
            if (typeof value !== 'string' || value.trim().length === 0) {
              throw new Error(`${config.name} requires a non-empty pageId`);
            }
          },
          parseHTML: element => element.getAttribute('data-page-id'),
          renderHTML: attributes => ({
            'data-page-id': attributes.pageId
          })
        },
        title: {
          default: 'Untitled',
          validate: (value: unknown) => {
            if (typeof value !== 'string') {
              throw new Error(`${config.name} title must be a string`);
            }
          },
          parseHTML: element => element.getAttribute('data-page-title') ?? 'Untitled',
          renderHTML: attributes => ({
            'data-page-title': attributes.title
          })
        }
      };
    },

    parseHTML() {
      return [
        {
          tag: `div[data-type="${config.dataType}"]`,
          getAttrs: element => {
            const pageId = element.getAttribute('data-page-id')?.trim();
            if (!pageId) return false;
            const title = element.getAttribute('data-page-title') ?? 'Untitled';
            return { pageId, title };
          }
        }
      ];
    },

    renderHTML({ HTMLAttributes }) {
      return ['div', mergeAttributes(HTMLAttributes, { 'data-type': config.dataType })];
    },

    renderText({ node }) {
      return typeof node.attrs.title === 'string' && node.attrs.title.length > 0
        ? node.attrs.title
        : 'Untitled';
    },

    renderMarkdown: node => {
      const pageId = typeof node.attrs?.pageId === 'string' ? node.attrs.pageId : '';
      const title =
        typeof node.attrs?.title === 'string' && node.attrs.title.length > 0
          ? node.attrs.title
          : 'Untitled';
      return `[${config.markdownEmoji} ${escapeMarkdownLinkText(title)}](darang://page/${pageId})`;
    }
  });
}

/**
 * Headless block atom node representing a link to a child notebook document.
 * Serializes to `[📄 Title](darang://page/<id>)` in Markdown and intentionally
 * defines no Markdown parser so AI output and pasted Markdown cannot mint page links.
 */
export const PageBlockNode = createPageReferenceNode({
  name: 'pageBlock',
  dataType: 'page-block',
  markdownEmoji: '📄'
});

/**
 * Headless block atom node representing a non-parent link to an existing notebook document.
 * Serializes to `[🔗 Title](darang://page/<id>)` in Markdown and intentionally
 * defines no Markdown parser.
 */
export const PageLinkNode = createPageReferenceNode({
  name: 'pageLink',
  dataType: 'page-link',
  markdownEmoji: '🔗'
});
