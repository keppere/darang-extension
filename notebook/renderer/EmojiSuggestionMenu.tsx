import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { EditorView } from '@tiptap/pm/view';
import { Button } from '@host/renderer/ui';
import {
  applySkinTone,
  type EmojiEntry,
  type EmojiSkinToneId
} from '@ext/notebook/renderer/emojiCatalog';

export interface EmojiSuggestionMenuHandle {
  onKeyDown: (props: { view: EditorView; event: KeyboardEvent }) => boolean;
}

export interface EmojiSuggestionMenuProps {
  items: EmojiEntry[];
  query: string;
  loading: boolean;
  skinTone: EmojiSkinToneId;
  command: (item: EmojiEntry) => void;
}

export const EmojiSuggestionMenu = forwardRef<EmojiSuggestionMenuHandle, EmojiSuggestionMenuProps>(
  function EmojiSuggestionMenu({ items, query, loading, skinTone, command }, ref) {
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [prevQuery, setPrevQuery] = useState(query);
    const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

    if (query !== prevQuery) {
      setPrevQuery(query);
      setSelectedIndex(0);
    }

    const activeIndex = items.length === 0 ? -1 : Math.min(selectedIndex, items.length - 1);

    useEffect(() => {
      const el = activeIndex >= 0 ? itemRefs.current[activeIndex] : null;
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest' });
      }
    }, [activeIndex, items.length]);

    const picksWhenLoaded = useRef(false);
    useEffect(() => {
      picksWhenLoaded.current = false;
    }, [query]);
    useImperativeHandle(
      ref,
      () => ({
        onKeyDown: ({ view, event }) => {
          if (event.isComposing || event.keyCode === 229 || view.composing) {
            return false;
          }
          if (items.length === 0 && !loading) return false;

          if (items.length === 0 && event.key.startsWith('Arrow')) return false;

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

          if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault();
            // The items are still those of the text before the last key.
            if (loading) {
              picksWhenLoaded.current = true;
              return true;
            }
            const chosen = items[activeIndex >= 0 ? activeIndex : 0];
            if (chosen) command(chosen);
            return true;
          }

          return false;
        }
      }),
      [items, activeIndex, command, loading]
    );

    useEffect(() => {
      if (loading || !picksWhenLoaded.current) return;
      picksWhenLoaded.current = false;
      if (items[0]) command(items[0]);
    }, [loading, items, command]);

    return (
      <div
        data-testid="notebook-emoji-suggestion-menu"
        role="listbox"
        aria-label="Emoji suggestions"
        className="bg-bg-elevated border-border relative z-9999 flex max-h-[260px] w-[280px] max-w-[calc(100vw-16px)] flex-col gap-0.5 overflow-y-auto rounded-md border p-1 shadow-lg"
      >
        {loading && items.length === 0 ? (
          <div className="text-text-muted px-2.5 py-2 text-xs">Loading emojis…</div>
        ) : items.length === 0 ? (
          <div className="text-text-muted px-2.5 py-2 text-xs">No matching emojis</div>
        ) : (
          items.map((item, idx) => {
            const isSelected = idx === activeIndex;
            const renderedEmoji = applySkinTone(item.emoji, skinTone);
            const primaryName = item.names[0] ?? '';
            return (
              <Button
                key={`${primaryName}:${item.emoji}`}
                ref={el => {
                  itemRefs.current[idx] = el;
                }}
                type="button"
                variant="ghost"
                size="sm"
                role="option"
                aria-selected={isSelected}
                data-testid={`emoji-suggestion-${primaryName}`}
                className={`h-7 w-full justify-start gap-2 px-2 py-1 text-left ${
                  isSelected ? 'aria-selected:bg-bg-hover text-text-primary' : 'text-text-secondary'
                }`}
                onMouseDown={e => e.preventDefault()}
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={() => command(item)}
              >
                <span className="notebook-emoji-glyph flex w-5 shrink-0 items-center justify-center text-base">
                  {renderedEmoji}
                </span>
                <span className="text-text-primary shrink-0 text-xs font-medium">
                  :{primaryName}:
                </span>
                <span className="text-text-muted min-w-0 flex-1 truncate text-[11px] font-normal">
                  {item.description}
                </span>
              </Button>
            );
          })
        )}
      </div>
    );
  }
);
