import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Search, X } from 'lucide-react';
import { Badge, Button, Input } from '@host/renderer/ui';
import { computeEmojiPopoverPosition } from '@ext/notebook/renderer/emojiCatalog';
import {
  buildPageLinkCandidates,
  filterPageLinkCandidates,
  type PageLinkCandidate
} from '@ext/notebook/renderer/pageLinkCatalog';
import { useCloudDocumentsAndFolders, useHostTabs } from '@host/renderer/cloudDocuments';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';

const DEFAULT_PICKER_WIDTH = 320;
const DEFAULT_PICKER_HEIGHT = 320;

export interface PageLinkPickerProps {
  anchorRect: DOMRect;
  currentDocId?: string;
  onSelect: (candidate: PageLinkCandidate) => void;
  onClose: (restoreFocus?: boolean) => void;
}

function getOptionId(listboxId: string, index: number): string {
  return `${listboxId}-option-${index}`;
}

function isImeEvent(e: React.KeyboardEvent<HTMLElement>, isComposing: boolean): boolean {
  return isComposing || e.nativeEvent.isComposing || e.keyCode === 229;
}

function usePickerViewportPosition(
  pickerRef: React.RefObject<HTMLDivElement | null>,
  anchorRect: DOMRect,
  layoutKey: string
): void {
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

function PageLinkOptionRow({
  id,
  candidate,
  isActive,
  itemRef,
  onHover,
  onSelect
}: {
  id: string;
  candidate: PageLinkCandidate;
  isActive: boolean;
  itemRef: (el: HTMLButtonElement | null) => void;
  onHover: () => void;
  onSelect: () => void;
}) {
  return (
    <Button
      ref={itemRef}
      id={id}
      type="button"
      variant="ghost"
      size="sm"
      role="option"
      aria-selected={isActive}
      data-active={isActive ? 'true' : 'false'}
      data-testid={`page-link-option-${candidate.id}`}
      title={
        candidate.ancestorPath ? `${candidate.title} — ${candidate.ancestorPath}` : candidate.title
      }
      className={`h-auto w-full items-start justify-start gap-2 px-2 py-1.5 text-left ${
        isActive ? 'aria-selected:bg-bg-hover text-text-primary' : 'text-text-secondary'
      }`}
      onMouseDown={e => e.preventDefault()}
      onMouseEnter={onHover}
      onClick={onSelect}
    >
      <span className="text-text-muted mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
        <FileText size={14} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="text-text-primary truncate text-xs font-medium">{candidate.title}</span>
          {candidate.isConflictCopy && (
            <Badge
              variant="warning"
              data-testid={`page-link-conflict-${candidate.id}`}
              className="shrink-0"
            >
              Conflict
            </Badge>
          )}
        </span>
        {candidate.ancestorPath && (
          <span
            data-testid={`page-link-option-path-${candidate.id}`}
            className="text-text-muted truncate text-[11px] font-normal"
          >
            {candidate.ancestorPath}
          </span>
        )}
      </span>
    </Button>
  );
}

export function PageLinkPicker({
  anchorRect,
  currentDocId,
  onSelect,
  onClose
}: PageLinkPickerProps) {
  const listboxId = useId();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const pickerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const isComposingRef = useRef(false);
  const keyboardNavRef = useRef(false);

  const { documents, folderTree } = useCloudDocumentsAndFolders();
  const openTabs = useHostTabs();
  const notebooks = useNotebookStore(s => s.notebooks);

  const candidates = useMemo(
    () => buildPageLinkCandidates(documents, openTabs, notebooks, currentDocId, folderTree),
    [documents, openTabs, notebooks, currentDocId, folderTree]
  );

  const filtered = useMemo(
    () => filterPageLinkCandidates(candidates, searchQuery),
    [candidates, searchQuery]
  );

  const activeIndex =
    filtered.length === 0 ? -1 : Math.min(Math.max(0, selectedIndex), filtered.length - 1);
  const activeOptionId = activeIndex >= 0 ? getOptionId(listboxId, activeIndex) : undefined;

  useEffect(() => {
    const frame = requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  usePickerViewportPosition(pickerRef, anchorRect, `${filtered.length}:${searchQuery}`);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || pickerRef.current?.contains(target)) return;
      onClose(false);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [onClose]);

  useEffect(() => {
    if (!keyboardNavRef.current || activeIndex < 0) return;
    keyboardNavRef.current = false;
    const el = optionRefs.current[activeIndex];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, filtered.length]);

  const handleDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isImeEvent(e, isComposingRef.current)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    }
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeEvent(e, isComposingRef.current) || filtered.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      keyboardNavRef.current = true;
      setSelectedIndex(prev => {
        const current = Math.min(prev, filtered.length - 1);
        return (current + 1) % filtered.length;
      });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      keyboardNavRef.current = true;
      setSelectedIndex(prev => {
        const current = Math.min(prev, filtered.length - 1);
        return (current + filtered.length - 1) % filtered.length;
      });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = filtered[activeIndex >= 0 ? activeIndex : 0];
      if (chosen) onSelect(chosen);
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
      aria-label="Link to page"
      data-testid="notebook-page-link-picker"
      style={{
        position: 'fixed',
        left: `${initialPos.left}px`,
        top: `${initialPos.top}px`,
        zIndex: 9999
      }}
      className="bg-bg-elevated border-border flex max-h-[min(320px,calc(100vh-16px))] w-[320px] max-w-[calc(100vw-16px)] flex-col rounded-lg border shadow-lg"
      onKeyDown={handleDialogKeyDown}
    >
      <div className="border-border-subtle shrink-0 border-b p-2">
        <Input
          ref={searchInputRef as React.Ref<HTMLInputElement | HTMLTextAreaElement>}
          size="sm"
          role="combobox"
          aria-expanded="true"
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
          aria-label="Search pages"
          data-testid="page-link-picker-search"
          placeholder="Search pages to link…"
          leftIcon={<Search size={13} />}
          rightIcon={
            searchQuery ? (
              <Button
                type="button"
                variant="icon"
                size="sm"
                aria-label="Clear page search"
                className="h-4 w-4"
                onMouseDown={e => e.preventDefault()}
                onClick={() => {
                  setSearchQuery('');
                  setSelectedIndex(0);
                  searchInputRef.current?.focus();
                }}
              >
                <X size={11} />
              </Button>
            ) : undefined
          }
          value={searchQuery}
          onCompositionStart={() => {
            isComposingRef.current = true;
          }}
          onCompositionEnd={() => {
            isComposingRef.current = false;
          }}
          onChange={e => {
            setSearchQuery(e.target.value);
            setSelectedIndex(0);
          }}
          onKeyDown={handleSearchKeyDown}
        />
      </div>

      <div
        id={listboxId}
        role="listbox"
        aria-label="Notebook pages"
        data-testid="page-link-picker-list"
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1"
      >
        {filtered.length === 0 ? (
          <div
            data-testid="page-link-picker-empty"
            className="text-text-muted px-3 py-5 text-center text-xs"
          >
            {candidates.length === 0 ? 'No other pages in this workspace' : 'No matching pages'}
          </div>
        ) : (
          filtered.map((candidate, idx) => (
            <PageLinkOptionRow
              key={candidate.id}
              id={getOptionId(listboxId, idx)}
              candidate={candidate}
              isActive={idx === activeIndex}
              itemRef={el => {
                optionRefs.current[idx] = el;
              }}
              onHover={() => setSelectedIndex(idx)}
              onSelect={() => onSelect(candidate)}
            />
          ))
        )}
      </div>
    </div>,
    document.body
  );
}
