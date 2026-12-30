import { useState, useRef, useLayoutEffect, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, X } from 'lucide-react';
import type { DashboardWidgetType } from '@shared/types/query.types';
import { Button, Input } from '@host/renderer/ui';
import {
  CHART_CATEGORIES,
  chartItemFor,
  searchChartItems,
  type ChartItem
} from './chartCategoriesData';

interface ChartTypePickerProps {
  value: DashboardWidgetType;
  onChange: (val: DashboardWidgetType) => void;
}

export function ChartTypePicker({ value, onChange }: ChartTypePickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  // Every way of closing the picker also clears its search.
  const close = () => {
    setIsOpen(false);
    setQuery('');
  };
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState({ top: 0, left: 0, width: 330 });

  const activeItem = chartItemFor(value);
  const matches = query.trim() ? searchChartItems(query) : null;

  // Auto-calculate portal coordinates to stay strictly inside the Chart Editor Panel
  useLayoutEffect(() => {
    if (isOpen && triggerRef.current) {
      const triggerRect = triggerRef.current.getBoundingClientRect();
      const panel =
        triggerRef.current.closest('[data-panel="chart-editor"]') ||
        triggerRef.current.closest('.w-\\[360px\\]') ||
        triggerRef.current.closest('.bg-bg-surface');

      let left = triggerRect.left;
      let width = Math.min(330, triggerRect.width);

      if (panel) {
        const panelRect = panel.getBoundingClientRect();
        width = panelRect.width - 24;
        left = panelRect.left + 12;
      }

      const screenHeight = window.innerHeight;
      let top = triggerRect.bottom + 6;
      const popoverHeight = 440;

      if (top + popoverHeight > screenHeight - 16) {
        top = Math.max(16, triggerRect.top - popoverHeight - 6);
      }

      setCoords({ top, left, width });
    }
  }, [isOpen]);

  // Click Outside listener
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        isOpen &&
        triggerRef.current &&
        !triggerRef.current.contains(e.target as Node) &&
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
        setQuery('');
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const pick = (item: ChartItem) => {
    onChange(item.value);
    close();
  };

  const renderItem = (item: ChartItem) => {
    const isSelected = item.value === activeItem.value;
    return (
      <button
        key={item.value}
        type="button"
        title={item.description}
        onClick={() => pick(item)}
        className={`group relative flex flex-col items-center gap-1 rounded-md border p-1 text-left transition-colors ${
          isSelected
            ? 'border-accent bg-accent/15'
            : 'border-border bg-bg-surface hover:border-accent/60 hover:bg-bg-hover'
        }`}
      >
        <div className="h-9 w-full overflow-hidden">{item.svg}</div>
        <span className="text-text-primary w-full truncate text-center text-[9.5px] leading-tight font-medium">
          {item.label}
        </span>
      </button>
    );
  };

  return (
    <div className="relative inline-block w-full">
      {/* Trigger Button */}
      <Button
        ref={triggerRef}
        type="button"
        variant="secondary"
        onClick={() => (isOpen ? close() : setIsOpen(true))}
        className="h-9! w-full! justify-between! px-3! text-xs! font-medium!"
      >
        <div className="flex items-center gap-2 overflow-hidden">
          <span className="text-accent flex items-center">{activeItem.icon}</span>
          <span className="truncate">{activeItem.label}</span>
        </div>
        <ChevronDown size={14} className="text-text-muted shrink-0" />
      </Button>

      {/* Portal Popover Grid Menu strictly clamped inside Chart Editor Sidebar */}
      {isOpen &&
        createPortal(
          <div
            ref={popoverRef}
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: coords.width,
              zIndex: 99999
            }}
            className="bg-bg-panel border-border animate-fade-in flex max-h-[440px] flex-col overflow-hidden rounded-lg border shadow-2xl"
          >
            <div className="border-border bg-bg-surface flex items-center justify-between border-b px-3.5 py-2">
              <span className="text-text-primary text-[11px] font-semibold tracking-wider uppercase">
                Select Visualization Type
              </span>
              <button
                onClick={close}
                className="text-text-muted hover:text-text-primary rounded p-0.5"
              >
                <X size={13} />
              </button>
            </div>

            <div className="border-border border-b px-3 py-2">
              <Input
                autoFocus
                size="sm"
                type="text"
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Escape') {
                    // The drawer behind the picker listens for Escape too.
                    e.stopPropagation();
                    close();
                  }
                  if (e.key === 'Enter' && matches && matches.length > 0) pick(matches[0]);
                }}
                placeholder="Search visualizations…"
                aria-label="Search visualizations"
              />
            </div>
            <div className="flex-1 space-y-4 overflow-y-auto p-3">
              {matches ? (
                matches.length > 0 ? (
                  <div className="grid grid-cols-3 gap-1.5">{matches.map(renderItem)}</div>
                ) : (
                  <div className="text-text-muted py-6 text-center text-xs">
                    No visualization matches “{query}”.
                  </div>
                )
              ) : (
                CHART_CATEGORIES.map(cat => (
                  <div key={cat.name} className="space-y-1.5">
                    <div className="text-text-muted border-border flex items-center gap-2 border-b pb-0.5 text-[10px] font-semibold tracking-wider uppercase">
                      <span>{cat.name}</span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">{cat.items.map(renderItem)}</div>
                  </div>
                ))
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
