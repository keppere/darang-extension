import { useState, useRef, useLayoutEffect, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, X } from 'lucide-react';
import type { DashboardWidgetType } from '@shared/types/query.types';
import { Button } from '@host/renderer/ui';
import { CHART_CATEGORIES } from './chartCategoriesData';

interface ChartTypePickerProps {
  value: DashboardWidgetType;
  onChange: (val: DashboardWidgetType) => void;
}

export function ChartTypePicker({ value, onChange }: ChartTypePickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState({ top: 0, left: 0, width: 330 });

  const allItems = CHART_CATEGORIES.flatMap(c => c.items);
  const activeItem = allItems.find(item => item.value === value) || allItems[0];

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
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  return (
    <div className="relative inline-block w-full">
      {/* Trigger Button */}
      <Button
        ref={triggerRef}
        type="button"
        variant="secondary"
        onClick={() => setIsOpen(prev => !prev)}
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
                onClick={() => setIsOpen(false)}
                className="text-text-muted hover:text-text-primary rounded p-0.5"
              >
                <X size={13} />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-3">
              {CHART_CATEGORIES.map(cat => (
                <div key={cat.name} className="space-y-1.5">
                  <div className="text-text-muted border-border flex items-center gap-2 border-b pb-0.5 text-[10px] font-semibold tracking-wider uppercase">
                    <span>{cat.name}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {cat.items.map(item => {
                      const isSelected = item.value === value;
                      return (
                        <button
                          key={item.value}
                          type="button"
                          onClick={() => {
                            onChange(item.value);
                            setIsOpen(false);
                          }}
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
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
