import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Editor, Range } from '@tiptap/core';
import {
  CheckSquare,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  Minus,
  Quote,
  Table2,
  Type
} from 'lucide-react';
import { Button } from '@host/renderer/ui';
import {
  COLOR_SLASH_COMMANDS,
  filterColorSlashCommands
} from '@ext/notebook/renderer/colorSlashCommands';
import {
  EMOJI_SLASH_COMMANDS,
  filterEmojiSlashCommands
} from '@ext/notebook/renderer/emojiSlashCommands';
import {
  PAGE_SLASH_COMMANDS,
  filterPageSlashCommands
} from '@ext/notebook/renderer/pageSlashCommands';
import { filterExtensionBlockCommands } from '@ext/notebook/renderer/extensionBlockCommands';
import { filterTableSlashCommands } from '@ext/notebook/renderer/tableActions';

export interface SlashCommandItem {
  id: string;
  title: string;
  description: string;
  keywords: string[];
  icon: React.ReactNode;
  disabled?: boolean;
  command: (editor: Editor, range: Range) => void;
}

/** Resolve a viewport DOMRect at `pos` for anchoring slash-opened popovers at the caret. */
export function resolveCaretAnchorRect(editor: Editor, pos: number): DOMRect {
  try {
    const coords = editor.view.coordsAtPos(pos);
    return new DOMRect(
      coords.left,
      coords.top,
      Math.max(1, coords.right - coords.left),
      Math.max(16, coords.bottom - coords.top)
    );
  } catch {
    return editor.view.dom.getBoundingClientRect();
  }
}

const BASE_SLASH_COMMANDS: SlashCommandItem[] = [
  {
    id: 'text',
    title: 'Text',
    description: 'Plain paragraph',
    keywords: ['text', 'paragraph', 'plain', 'p'],
    icon: <Type size={14} />,
    command: (editor, range) => {
      editor.chain().focus().deleteRange(range).setParagraph().run();
    }
  },
  {
    id: 'h1',
    title: 'Heading 1',
    description: 'Large section heading',
    keywords: ['h1', 'heading1', 'heading 1', 'title'],
    icon: <Heading1 size={14} />,
    command: (editor, range) => {
      editor.chain().focus().deleteRange(range).setHeading({ level: 1 }).run();
    }
  },
  {
    id: 'h2',
    title: 'Heading 2',
    description: 'Medium section heading',
    keywords: ['h2', 'heading2', 'heading 2', 'subtitle'],
    icon: <Heading2 size={14} />,
    command: (editor, range) => {
      editor.chain().focus().deleteRange(range).setHeading({ level: 2 }).run();
    }
  },
  {
    id: 'h3',
    title: 'Heading 3',
    description: 'Small section heading',
    keywords: ['h3', 'heading3', 'heading 3'],
    icon: <Heading3 size={14} />,
    command: (editor, range) => {
      editor.chain().focus().deleteRange(range).setHeading({ level: 3 }).run();
    }
  },
  {
    id: 'bulletList',
    title: 'Bulleted list',
    description: 'Create a simple bulleted list',
    keywords: ['bullet', 'bulleted', 'list', 'ul', 'unordered'],
    icon: <List size={14} />,
    command: (editor, range) => {
      editor.chain().focus().deleteRange(range).toggleBulletList().run();
    }
  },
  {
    id: 'orderedList',
    title: 'Numbered list',
    description: 'Create a list with numbering',
    keywords: ['numbered', 'ordered', 'list', 'ol'],
    icon: <ListOrdered size={14} />,
    command: (editor, range) => {
      editor.chain().focus().deleteRange(range).toggleOrderedList().run();
    }
  },
  {
    id: 'taskList',
    title: 'To-do list',
    description: 'Track tasks with a checkbox',
    keywords: ['todo', 'to-do', 'task', 'checkbox', 'check'],
    icon: <CheckSquare size={14} />,
    command: (editor, range) => {
      editor.chain().focus().deleteRange(range).toggleTaskList().run();
    }
  },
  {
    id: 'blockquote',
    title: 'Quote',
    description: 'Capture a quote or callout note',
    keywords: ['quote', 'blockquote'],
    icon: <Quote size={14} />,
    command: (editor, range) => {
      editor.chain().focus().deleteRange(range).toggleBlockquote().run();
    }
  },
  {
    id: 'codeBlock',
    title: 'Code block',
    description: 'Capture a code or SQL snippet',
    keywords: ['code', 'codeblock', 'sql', 'pre', 'snippet'],
    icon: <Code2 size={14} />,
    command: (editor, range) => {
      editor.chain().focus().deleteRange(range).setCodeBlock().run();
    }
  },
  {
    id: 'divider',
    title: 'Divider',
    description: 'Visually divide blocks',
    keywords: ['divider', 'hr', 'horizontal', 'rule', 'line', 'separator'],
    icon: <Minus size={14} />,
    command: (editor, range) => {
      editor.chain().focus().deleteRange(range).setHorizontalRule().run();
    }
  },
  {
    id: 'table',
    title: 'Table',
    description: 'Insert a 3×3 table',
    keywords: ['table', 'grid', 'rows', 'columns'],
    icon: <Table2 size={14} />,
    command: (editor, range) => {
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
        .command(({ tr, state }) => {
          const paragraphType = state.schema.nodes.paragraph;
          if (tr.doc.lastChild?.type.name === 'table' && paragraphType) {
            tr.insert(tr.doc.content.size, paragraphType.create());
          }
          return true;
        })
        .run();
    }
  }
];

export const SLASH_COMMANDS: SlashCommandItem[] = [
  ...BASE_SLASH_COMMANDS,
  ...PAGE_SLASH_COMMANDS,
  ...EMOJI_SLASH_COMMANDS,
  ...COLOR_SLASH_COMMANDS
];

/** Score how well `item` matches a lowercased trimmed `normalizedQuery` (lower is better). */
function scoreSlashCommandMatch(item: SlashCommandItem, normalizedQuery: string): number {
  const title = item.title.toLowerCase();
  if (title === normalizedQuery) return 0;
  if (title.startsWith(normalizedQuery)) return 1;
  if (item.keywords.some(kw => kw === normalizedQuery)) return 2;
  if (item.keywords.some(kw => kw.startsWith(normalizedQuery))) return 3;
  if (title.includes(normalizedQuery)) return 4;
  if (item.keywords.some(kw => kw.includes(normalizedQuery))) return 5;
  if (item.description.toLowerCase().includes(normalizedQuery)) return 6;
  return 7;
}

/** Rank matched slash commands stably so exact and prefix matches precede keyword substring hits. */
export function rankSlashCommands(
  commands: readonly SlashCommandItem[],
  query: string
): SlashCommandItem[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized || commands.length <= 1) return [...commands];
  return [...commands].sort(
    (a, b) => scoreSlashCommandMatch(a, normalized) - scoreSlashCommandMatch(b, normalized)
  );
}

/** Filter a command list by case-insensitive substring match on title, description, or keywords. */
export function matchSlashCommands(
  commands: readonly SlashCommandItem[],
  query: string
): SlashCommandItem[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...commands];
  const matched = commands.filter(
    item =>
      item.title.toLowerCase().includes(normalized) ||
      item.description.toLowerCase().includes(normalized) ||
      item.keywords.some(kw => kw.includes(normalized))
  );
  return rankSlashCommands(matched, normalized);
}

/** Filter slash commands by case-insensitive substring match and rank exact/prefix title matches first. */
export function filterSlashCommands(query: string, editor?: Editor | null): SlashCommandItem[] {
  const baseMatches = matchSlashCommands(BASE_SLASH_COMMANDS, query);
  const pageMatches = filterPageSlashCommands(query, editor);
  const extensionMatches = filterExtensionBlockCommands(query, editor);
  const emojiMatches = filterEmojiSlashCommands(query, editor);
  const colorMatches = filterColorSlashCommands(query, editor);
  const laterMatches = [...extensionMatches, ...emojiMatches, ...colorMatches];

  // Place `Page` right after `Text` so it is reachable without scrolling in `+` and `/`.
  const mergedBlocks =
    baseMatches[0]?.id === 'text'
      ? [baseMatches[0], ...pageMatches, ...baseMatches.slice(1), ...laterMatches]
      : [...pageMatches, ...baseMatches, ...laterMatches];

  const rankedBlocks = rankSlashCommands(mergedBlocks, query);
  if (editor?.isActive('table')) {
    return [...rankSlashCommands(filterTableSlashCommands(query), query), ...rankedBlocks];
  }
  return rankedBlocks;
}

export interface SlashMenuHandle {
  onKeyDown: (props: { event: KeyboardEvent }) => boolean;
}

export interface SlashMenuProps {
  items: SlashCommandItem[];
  command: (item: SlashCommandItem) => void;
}

export const SlashMenu = forwardRef<SlashMenuHandle, SlashMenuProps>(function SlashMenu(
  { items, command },
  ref
) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const itemsKey = items.map(item => item.id).join('\0');
  const [prevItemsKey, setPrevItemsKey] = useState(itemsKey);
  if (itemsKey !== prevItemsKey) {
    setPrevItemsKey(itemsKey);
    setSelectedIndex(0);
  }
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIndex = items.length === 0 ? -1 : Math.min(selectedIndex, items.length - 1);

  useEffect(() => {
    const el = activeIndex >= 0 ? itemRefs.current[activeIndex] : null;
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, items.length]);

  useImperativeHandle(
    ref,
    () => ({
      onKeyDown: ({ event }) => {
        if (items.length === 0) return false;

        if (event.key === 'ArrowUp') {
          event.preventDefault();
          setSelectedIndex(prev => {
            const current = Math.min(prev, items.length - 1);
            return (current + items.length - 1) % items.length;
          });
          return true;
        }

        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setSelectedIndex(prev => {
            const current = Math.min(prev, items.length - 1);
            return (current + 1) % items.length;
          });
          return true;
        }

        if (event.key === 'Enter') {
          event.preventDefault();
          const chosen = items[activeIndex >= 0 ? activeIndex : 0];
          if (chosen && !chosen.disabled) command(chosen);
          return true;
        }

        return false;
      }
    }),
    [items, activeIndex, command]
  );

  return (
    <div
      data-testid="notebook-slash-menu"
      role="listbox"
      aria-label="Insert block"
      className="bg-bg-elevated border-border relative z-9999 flex max-h-[300px] w-[260px] flex-col gap-0.5 overflow-y-auto rounded-md border p-1 shadow-lg"
    >
      {items.length === 0 ? (
        <div className="text-text-muted px-2.5 py-2 text-xs">No matching blocks</div>
      ) : (
        items.map((item, idx) => {
          const isSelected = idx === activeIndex;
          return (
            <Button
              key={item.id}
              ref={el => {
                itemRefs.current[idx] = el;
              }}
              type="button"
              variant="ghost"
              size="sm"
              role="option"
              aria-selected={isSelected}
              aria-disabled={item.disabled || undefined}
              data-testid={`slash-item-${item.id}`}
              className={`h-auto w-full justify-start gap-2.5 px-2 py-1.5 text-left ${
                item.disabled
                  ? 'text-text-muted cursor-not-allowed opacity-55'
                  : isSelected
                    ? 'aria-selected:bg-bg-hover text-text-primary'
                    : 'text-text-secondary'
              }`}
              onMouseDown={e => e.preventDefault()}
              onMouseEnter={() => setSelectedIndex(idx)}
              onClick={() => {
                if (!item.disabled) command(item);
              }}
            >
              <span className="bg-bg-surface border-border-subtle text-text-muted flex h-6 w-6 shrink-0 items-center justify-center rounded border">
                {item.icon}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-text-primary truncate text-xs font-medium">{item.title}</span>
                <span className="text-text-muted truncate text-[11px] font-normal">
                  {item.description}
                </span>
              </span>
            </Button>
          );
        })
      )}
    </div>
  );
});
