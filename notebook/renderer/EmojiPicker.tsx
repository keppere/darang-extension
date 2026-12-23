import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { createPortal } from 'react-dom';
import {
  Apple,
  ChevronDown,
  Clock,
  Dog,
  Flag,
  Hand,
  Hash,
  Lightbulb,
  Plane,
  Search,
  Smile,
  Trophy,
  X
} from 'lucide-react';
import { Button, Input, LogoLoader } from '@host/renderer/ui';
import {
  EMOJI_CATEGORIES,
  EMOJI_SKIN_TONES,
  applySkinTone,
  computeEmojiPopoverPosition,
  getCachedEmojiCatalog,
  getStoredRecentEmojis,
  getStoredSkinTone,
  loadEmojiCatalog,
  searchEmojis,
  setStoredSkinTone,
  stripSkinToneModifiers,
  type EmojiCategory,
  type EmojiEntry,
  type EmojiSkinToneId
} from '@ext/notebook/renderer/emojiCatalog';

const GRID_COLUMNS = 8;
const DEFAULT_PICKER_WIDTH = 328;
const DEFAULT_PICKER_HEIGHT = 376;

export interface EmojiPickerProps {
  anchorRect: DOMRect;
  onSelect: (emoji: string) => void;
  onClose: (restoreFocus?: boolean) => void;
}

interface FlatEmojiItem {
  index: number;
  key: string;
  renderedEmoji: string;
  entry: EmojiEntry;
}

function getEmojiOptionId(listboxId: string, index: number): string {
  return `${listboxId}-option-${index}`;
}

interface EmojiSection {
  id: string;
  label: string;
  items: FlatEmojiItem[];
}

const CATEGORY_META: Record<EmojiCategory, { slug: string; icon: React.ReactNode }> = {
  'Smileys & Emotion': { slug: 'smileys', icon: <Smile size={14} /> },
  'People & Body': { slug: 'people', icon: <Hand size={14} /> },
  'Animals & Nature': { slug: 'animals', icon: <Dog size={14} /> },
  'Food & Drink': { slug: 'food', icon: <Apple size={14} /> },
  'Travel & Places': { slug: 'travel', icon: <Plane size={14} /> },
  Activities: { slug: 'activities', icon: <Trophy size={14} /> },
  Objects: { slug: 'objects', icon: <Lightbulb size={14} /> },
  Symbols: { slug: 'symbols', icon: <Hash size={14} /> },
  Flags: { slug: 'flags', icon: <Flag size={14} /> }
};

function buildEmojiIndexMap(catalog: readonly EmojiEntry[]): Map<string, EmojiEntry> {
  const map = new Map<string, EmojiEntry>();
  for (const entry of catalog) {
    if (!map.has(entry.emoji)) map.set(entry.emoji, entry);
  }
  return map;
}

function buildFallbackEntry(emoji: string): EmojiEntry {
  return {
    emoji,
    names: ['recent'],
    tags: [],
    description: 'recently used emoji',
    category: 'Smileys & Emotion',
    supportsSkinTone: false
  };
}

function buildEmojiSections(
  catalog: readonly EmojiEntry[] | null,
  searchQuery: string,
  recentEmojis: readonly string[],
  skinTone: EmojiSkinToneId
): EmojiSection[] {
  if (!catalog) return [];
  let nextIndex = 0;
  const trimmed = searchQuery.trim();
  if (trimmed) {
    const hits = searchEmojis(catalog, trimmed, { recentEmojis, limit: 80 });
    if (hits.length === 0) return [];
    return [
      {
        id: 'search',
        label: 'Search results',
        items: hits.map(entry => ({
          index: nextIndex++,
          key: `search:${entry.names[0]}`,
          renderedEmoji: applySkinTone(entry.emoji, skinTone),
          entry
        }))
      }
    ];
  }

  const built: EmojiSection[] = [];
  if (recentEmojis.length > 0) {
    const byEmoji = buildEmojiIndexMap(catalog);
    built.push({
      id: 'recent',
      label: 'Recent',
      items: recentEmojis.map((emoji, idx) => ({
        index: nextIndex++,
        key: `recent:${idx}:${emoji}`,
        renderedEmoji: emoji,
        entry:
          byEmoji.get(emoji) ??
          byEmoji.get(stripSkinToneModifiers(emoji)) ??
          buildFallbackEntry(emoji)
      }))
    });
  }

  const grouped = new Map<
    EmojiCategory,
    Array<{ key: string; renderedEmoji: string; entry: EmojiEntry }>
  >();
  for (const category of EMOJI_CATEGORIES) grouped.set(category, []);
  for (const entry of catalog) {
    grouped.get(entry.category)?.push({
      key: `${entry.category}:${entry.names[0]}`,
      renderedEmoji: applySkinTone(entry.emoji, skinTone),
      entry
    });
  }
  for (const category of EMOJI_CATEGORIES) {
    const rawItems = grouped.get(category) ?? [];
    if (rawItems.length > 0) {
      built.push({
        id: category,
        label: category,
        items: rawItems.map(item => ({ index: nextIndex++, ...item }))
      });
    }
  }
  return built;
}

interface EmojiGridSectionProps {
  listboxId: string;
  sectionIndex: number;
  section: EmojiSection;
  activeKey: string | null;
  setSectionRef: (id: string, el: HTMLDivElement | null) => void;
  onHoverItem: (item: FlatEmojiItem) => void;
  onSelectEmoji: (emoji: string) => void;
}

const EmojiGridSection = memo(function EmojiGridSection({
  listboxId,
  sectionIndex,
  section,
  activeKey,
  setSectionRef,
  onHoverItem,
  onSelectEmoji
}: EmojiGridSectionProps) {
  const headingId = `${listboxId}-section-${sectionIndex}`;
  return (
    <div
      ref={el => setSectionRef(section.id, el)}
      role="group"
      aria-labelledby={headingId}
      data-emoji-section={section.id}
      className="flex flex-col gap-1"
    >
      <div
        id={headingId}
        className="bg-bg-elevated text-text-muted sticky top-0 z-10 px-1 py-0.5 text-[11px] font-semibold"
      >
        {section.label}
      </div>
      <div role="presentation" className="notebook-emoji-picker-grid">
        {section.items.map(item => {
          const isActive = item.key === activeKey;
          const primaryName = item.entry.names[0] ?? 'emoji';
          return (
            <Button
              key={item.key}
              id={getEmojiOptionId(listboxId, item.index)}
              type="button"
              variant="ghost"
              size="sm"
              role="option"
              aria-selected={isActive}
              aria-label={item.entry.description}
              title={`:${primaryName}: — ${item.entry.description}`}
              data-active={isActive ? 'true' : 'false'}
              data-emoji-key={item.key}
              data-testid={`emoji-tile-${primaryName}`}
              className="notebook-emoji-tile notebook-emoji-glyph"
              onMouseDown={e => e.preventDefault()}
              onMouseEnter={() => onHoverItem(item)}
              onClick={() => onSelectEmoji(item.renderedEmoji)}
            >
              {item.renderedEmoji}
            </Button>
          );
        })}
      </div>
    </div>
  );
});

function SkinToneSelector({
  skinTone,
  open,
  onToggle,
  onSelectTone
}: {
  skinTone: EmojiSkinToneId;
  open: boolean;
  onToggle: () => void;
  onSelectTone: (tone: EmojiSkinToneId) => void;
}) {
  const currentTone = EMOJI_SKIN_TONES.find(tone => tone.id === skinTone) ?? EMOJI_SKIN_TONES[0];

  return (
    <div className="relative shrink-0">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        aria-label={`Skin tone: ${currentTone.label}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid="emoji-skin-tone-trigger"
        title={`Skin tone: ${currentTone.label}`}
        className="h-6 gap-1 px-1.5 text-xs"
        onMouseDown={e => e.preventDefault()}
        onClick={onToggle}
      >
        <span className="notebook-emoji-glyph text-sm">{currentTone.preview}</span>
        <ChevronDown size={11} />
      </Button>

      {open && (
        <div
          role="listbox"
          aria-label="Select skin tone"
          data-testid="emoji-skin-tone-menu"
          className="bg-bg-elevated border-border absolute top-full right-0 z-20 mt-1 flex items-center gap-0.5 rounded-md border p-1 shadow-lg"
        >
          {EMOJI_SKIN_TONES.map(tone => {
            const isSelected = tone.id === skinTone;
            return (
              <Button
                key={tone.id}
                type="button"
                variant="icon"
                size="sm"
                role="option"
                aria-selected={isSelected}
                aria-label={tone.label}
                title={tone.label}
                data-testid={`emoji-skin-tone-${tone.id}`}
                data-active={isSelected ? 'true' : 'false'}
                className={`notebook-emoji-glyph h-7 w-7 px-0 text-base ${
                  isSelected ? 'bg-accent-subtle text-accent' : ''
                }`}
                onMouseDown={e => e.preventDefault()}
                onClick={() => onSelectTone(tone.id)}
              >
                {tone.preview}
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function EmojiCategoryTabs({
  hasRecents,
  activeCategory,
  onSelectCategory
}: {
  hasRecents: boolean;
  activeCategory: string;
  onSelectCategory: (categoryId: string) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Emoji categories"
      data-testid="emoji-category-tabs"
      className="border-border-subtle flex items-center justify-between gap-0.5 border-b px-1.5 py-1"
    >
      {hasRecents && (
        <Button
          type="button"
          variant="icon"
          size="sm"
          role="tab"
          aria-selected={activeCategory === 'recent'}
          aria-label="Recent emojis"
          title="Recent"
          data-testid="emoji-category-tab-recent"
          data-active={activeCategory === 'recent' ? 'true' : 'false'}
          className="notebook-emoji-category-tab h-7 w-7 px-0"
          onMouseDown={e => e.preventDefault()}
          onClick={() => onSelectCategory('recent')}
        >
          <Clock size={14} />
        </Button>
      )}
      {EMOJI_CATEGORIES.map(category => {
        const meta = CATEGORY_META[category];
        const isSelected = activeCategory === category;
        return (
          <Button
            key={category}
            type="button"
            variant="icon"
            size="sm"
            role="tab"
            aria-selected={isSelected}
            aria-label={category}
            title={category}
            data-testid={`emoji-category-tab-${meta.slug}`}
            data-active={isSelected ? 'true' : 'false'}
            className="notebook-emoji-category-tab h-7 w-7 px-0"
            onMouseDown={e => e.preventDefault()}
            onClick={() => onSelectCategory(category)}
          >
            {meta.icon}
          </Button>
        );
      })}
    </div>
  );
}

function EmojiPickerSearchHeader({
  searchInputRef,
  listboxId,
  activeOptionId,
  searchQuery,
  skinTone,
  toneMenuOpen,
  onSearchChange,
  onClearSearch,
  onSearchKeyDown,
  onToggleToneMenu,
  onSelectTone
}: {
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  listboxId: string;
  activeOptionId: string | undefined;
  searchQuery: string;
  skinTone: EmojiSkinToneId;
  toneMenuOpen: boolean;
  onSearchChange: (next: string) => void;
  onClearSearch: () => void;
  onSearchKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onToggleToneMenu: () => void;
  onSelectTone: (tone: EmojiSkinToneId) => void;
}) {
  return (
    <div className="border-border-subtle flex items-center gap-1.5 border-b p-2">
      <div className="min-w-0 flex-1">
        <Input
          ref={searchInputRef as React.Ref<HTMLInputElement | HTMLTextAreaElement>}
          size="sm"
          role="combobox"
          aria-expanded="true"
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
          aria-label="Search emojis"
          data-testid="emoji-picker-search"
          placeholder="Search emoji…"
          leftIcon={<Search size={13} />}
          rightIcon={
            searchQuery ? (
              <Button
                type="button"
                variant="icon"
                size="sm"
                aria-label="Clear emoji search"
                className="h-4 w-4"
                onMouseDown={e => e.preventDefault()}
                onClick={onClearSearch}
              >
                <X size={11} />
              </Button>
            ) : undefined
          }
          value={searchQuery}
          onChange={e => onSearchChange(e.target.value)}
          onKeyDown={onSearchKeyDown}
        />
      </div>
      <SkinToneSelector
        skinTone={skinTone}
        open={toneMenuOpen}
        onToggle={onToggleToneMenu}
        onSelectTone={onSelectTone}
      />
    </div>
  );
}

function EmojiPickerGridBody({
  listboxId,
  gridScrollRef,
  catalog,
  sections,
  activeKey,
  searchQuery,
  activeCategory,
  sectionRefs,
  setSectionRef,
  onActiveCategoryChange,
  onHoverItem,
  onSelectEmoji
}: {
  listboxId: string;
  gridScrollRef: React.RefObject<HTMLDivElement | null>;
  catalog: readonly EmojiEntry[] | null;
  sections: EmojiSection[];
  activeKey: string | null;
  searchQuery: string;
  activeCategory: string;
  sectionRefs: React.RefObject<Map<string, HTMLDivElement>>;
  setSectionRef: (id: string, el: HTMLDivElement | null) => void;
  onActiveCategoryChange: (id: string) => void;
  onHoverItem: (item: FlatEmojiItem) => void;
  onSelectEmoji: (emoji: string) => void;
}) {
  return (
    <div
      id={listboxId}
      ref={gridScrollRef}
      role="listbox"
      aria-label="Emojis"
      data-testid="emoji-picker-grid"
      className="relative flex h-[250px] flex-col gap-2 overflow-y-auto px-2 py-1.5"
      onScroll={() => {
        const scrollEl = gridScrollRef.current;
        if (!scrollEl || searchQuery.trim()) return;
        const scrollTop = scrollEl.scrollTop + 12;
        let currentId = sections[0]?.id;
        for (const section of sections) {
          const el = sectionRefs.current.get(section.id);
          if (el && el.offsetTop <= scrollTop) currentId = section.id;
        }
        if (currentId && currentId !== activeCategory) onActiveCategoryChange(currentId);
      }}
    >
      {!catalog ? (
        <div className="text-text-muted flex h-full items-center justify-center gap-2 text-xs">
          <LogoLoader size={16} variant="chase" colorMode="monochrome" />
          <span>Loading emojis…</span>
        </div>
      ) : sections.length === 0 ? (
        <div className="text-text-muted flex h-full items-center justify-center text-xs">
          No matching emojis
        </div>
      ) : (
        sections.map((section, sectionIndex) => (
          <EmojiGridSection
            key={section.id}
            listboxId={listboxId}
            sectionIndex={sectionIndex}
            section={section}
            activeKey={activeKey && activeKey.startsWith(`${section.id}:`) ? activeKey : null}
            setSectionRef={setSectionRef}
            onHoverItem={onHoverItem}
            onSelectEmoji={onSelectEmoji}
          />
        ))
      )}
    </div>
  );
}

function EmojiPickerPreview({ activeItem }: { activeItem: FlatEmojiItem | null }) {
  return (
    <div
      data-testid="emoji-picker-preview"
      className="border-border-subtle text-text-muted flex h-8 items-center gap-2 border-t px-2.5 text-xs"
    >
      {activeItem ? (
        <>
          <span className="notebook-emoji-glyph text-base">{activeItem.renderedEmoji}</span>
          <span className="text-text-primary truncate font-medium">
            {activeItem.entry.description}
          </span>
          <span className="ml-auto shrink-0 font-mono text-[11px]">
            :{activeItem.entry.names[0]}:
          </span>
        </>
      ) : (
        <span>Select an emoji</span>
      )}
    </div>
  );
}

function useEmojiPickerPosition(
  pickerRef: React.RefObject<HTMLDivElement | null>,
  anchorRect: DOMRect,
  layoutKey: string
) {
  const syncPosition = useCallback(() => {
    const el = pickerRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const pos = computeEmojiPopoverPosition(
      anchorRect,
      {
        width: rect.width > 0 ? rect.width : DEFAULT_PICKER_WIDTH,
        height: rect.height > 0 ? rect.height : DEFAULT_PICKER_HEIGHT
      },
      { width: window.innerWidth, height: window.innerHeight },
      8
    );
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
  }, [pickerRef, anchorRect]);

  useLayoutEffect(() => {
    syncPosition();
  }, [syncPosition, layoutKey]);

  useEffect(() => {
    window.addEventListener('resize', syncPosition);
    return () => window.removeEventListener('resize', syncPosition);
  }, [syncPosition]);
}

function useActiveEmojiScroll(
  gridScrollRef: React.RefObject<HTMLDivElement | null>,
  keyboardNavRef: React.RefObject<boolean>,
  activeKey: string | null
) {
  useEffect(() => {
    if (!keyboardNavRef.current || !activeKey) return;
    keyboardNavRef.current = false;
    const escapedKey =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(activeKey)
        : activeKey.replace(/["\\]/g, '\\$&');
    const el = gridScrollRef.current?.querySelector(
      `[data-emoji-key="${escapedKey}"]`
    ) as HTMLElement | null;
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [gridScrollRef, keyboardNavRef, activeKey]);
}

export function EmojiPicker({ anchorRect, onSelect, onClose }: EmojiPickerProps) {
  const listboxId = useId();
  const [catalog, setCatalog] = useState<readonly EmojiEntry[] | null>(() =>
    getCachedEmojiCatalog()
  );
  const [recentEmojis] = useState<string[]>(() => getStoredRecentEmojis());
  const [skinTone, setSkinTone] = useState<EmojiSkinToneId>(() => getStoredSkinTone());
  const [toneMenuOpen, setToneMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>(() =>
    recentEmojis.length > 0 ? 'recent' : EMOJI_CATEGORIES[0]
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [hoveredItem, setHoveredItem] = useState<FlatEmojiItem | null>(null);

  const pickerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const gridScrollRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const keyboardNavRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void loadEmojiCatalog().then(entries => {
      if (!cancelled) setCatalog(entries);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  useEmojiPickerPosition(
    pickerRef,
    anchorRect,
    `${Boolean(catalog)}:${searchQuery}:${recentEmojis.length}`
  );

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || pickerRef.current?.contains(target)) return;
      onClose(false);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [onClose]);

  const sections = useMemo(
    () => buildEmojiSections(catalog, searchQuery, recentEmojis, skinTone),
    [catalog, searchQuery, recentEmojis, skinTone]
  );
  const flatItems = useMemo(() => sections.flatMap(section => section.items), [sections]);
  const clampedActiveIndex =
    flatItems.length === 0 ? -1 : Math.min(Math.max(0, activeIndex), flatItems.length - 1);
  const activeItem =
    hoveredItem ?? (clampedActiveIndex >= 0 ? flatItems[clampedActiveIndex] : null);
  const activeKey = clampedActiveIndex >= 0 ? flatItems[clampedActiveIndex].key : null;
  const activeOptionId =
    clampedActiveIndex >= 0
      ? getEmojiOptionId(listboxId, flatItems[clampedActiveIndex].index)
      : undefined;

  useActiveEmojiScroll(gridScrollRef, keyboardNavRef, activeKey);

  const setSectionRef = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) sectionRefs.current.set(id, el);
    else sectionRefs.current.delete(id);
  }, []);

  const handleHoverItem = useCallback((item: FlatEmojiItem) => setHoveredItem(item), []);

  const handleSelectTone = useCallback((tone: EmojiSkinToneId) => {
    setStoredSkinTone(tone);
    setSkinTone(tone);
    setToneMenuOpen(false);
    searchInputRef.current?.focus();
  }, []);

  const jumpToCategory = useCallback(
    (categoryId: string) => {
      setActiveCategory(categoryId);
      setHoveredItem(null);
      const sectionEl = sectionRefs.current.get(categoryId);
      const scrollEl = gridScrollRef.current;
      if (sectionEl && scrollEl) scrollEl.scrollTop = sectionEl.offsetTop;
      const targetSection = sections.find(s => s.id === categoryId);
      if (targetSection?.items.length) {
        const idx = flatItems.findIndex(item => item.key === targetSection.items[0].key);
        if (idx >= 0) setActiveIndex(idx);
      }
    },
    [sections, flatItems]
  );

  const handleDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (toneMenuOpen) setToneMenuOpen(false);
      else onClose(true);
    }
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (flatItems.length === 0) return;

    const moveGridIndex = (delta: number) => {
      e.preventDefault();
      keyboardNavRef.current = true;
      setHoveredItem(null);
      setActiveIndex(prev => Math.max(0, Math.min(flatItems.length - 1, prev + delta)));
    };

    if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = flatItems[clampedActiveIndex >= 0 ? clampedActiveIndex : 0];
      if (chosen) onSelect(chosen.renderedEmoji);
    } else if (e.key === 'ArrowDown') {
      moveGridIndex(GRID_COLUMNS);
    } else if (e.key === 'ArrowUp') {
      moveGridIndex(-GRID_COLUMNS);
    } else if (
      e.key === 'ArrowRight' &&
      (!searchQuery || e.currentTarget.selectionStart === e.currentTarget.value.length)
    ) {
      moveGridIndex(1);
    } else if (e.key === 'ArrowLeft' && (!searchQuery || e.currentTarget.selectionStart === 0)) {
      moveGridIndex(-1);
    }
  };

  const initialPos = computeEmojiPopoverPosition(
    anchorRect,
    { width: DEFAULT_PICKER_WIDTH, height: DEFAULT_PICKER_HEIGHT },
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1280, height: 800 },
    8
  );

  return createPortal(
    <div
      ref={pickerRef}
      role="dialog"
      aria-label="Emoji picker"
      data-testid="notebook-emoji-picker"
      style={{
        position: 'fixed',
        left: `${initialPos.left}px`,
        top: `${initialPos.top}px`,
        zIndex: 9999
      }}
      className="bg-bg-elevated border-border flex w-[328px] max-w-[calc(100vw-16px)] flex-col rounded-lg border shadow-lg"
      onKeyDown={handleDialogKeyDown}
    >
      <EmojiPickerSearchHeader
        searchInputRef={searchInputRef}
        listboxId={listboxId}
        activeOptionId={activeOptionId}
        searchQuery={searchQuery}
        skinTone={skinTone}
        toneMenuOpen={toneMenuOpen}
        onSearchChange={next => {
          setSearchQuery(next);
          setActiveIndex(0);
          setHoveredItem(null);
        }}
        onClearSearch={() => {
          setSearchQuery('');
          setActiveIndex(0);
          setHoveredItem(null);
          searchInputRef.current?.focus();
        }}
        onSearchKeyDown={handleSearchKeyDown}
        onToggleToneMenu={() => setToneMenuOpen(prev => !prev)}
        onSelectTone={handleSelectTone}
      />

      {!searchQuery.trim() && (
        <EmojiCategoryTabs
          hasRecents={recentEmojis.length > 0}
          activeCategory={activeCategory}
          onSelectCategory={jumpToCategory}
        />
      )}

      <EmojiPickerGridBody
        listboxId={listboxId}
        gridScrollRef={gridScrollRef}
        catalog={catalog}
        sections={sections}
        activeKey={activeKey}
        searchQuery={searchQuery}
        activeCategory={activeCategory}
        sectionRefs={sectionRefs}
        setSectionRef={setSectionRef}
        onActiveCategoryChange={setActiveCategory}
        onHoverItem={handleHoverItem}
        onSelectEmoji={onSelect}
      />

      <EmojiPickerPreview activeItem={activeItem} />
    </div>,
    document.body
  );
}
