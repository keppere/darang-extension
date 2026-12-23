import React from 'react';
import { ChevronRight, ChevronDown } from 'lucide-react';

interface AccordionSectionProps {
  title: string;
  isOpen: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}

export function AccordionSection({ title, isOpen, onToggle, children }: AccordionSectionProps) {
  return (
    <div className="border-border border-b select-none">
      <button
        type="button"
        onClick={onToggle}
        className={`bg-bg-app hover:bg-bg-hover flex w-full items-center justify-start gap-2.5 px-4 py-2.5 text-left transition-colors ${
          isOpen ? 'border-border/60 border-b font-semibold' : ''
        }`}
      >
        {isOpen ? (
          <ChevronDown size={14} className="text-text-secondary shrink-0" />
        ) : (
          <ChevronRight size={14} className="text-text-muted shrink-0" />
        )}
        <span className="text-text-primary text-xs font-semibold tracking-wider uppercase">
          {title}
        </span>
      </button>

      {isOpen && (
        <div className="bg-bg-app p-3">
          <div className="border-border bg-bg-surface flex flex-col gap-3.5 rounded border p-3.5">
            {children}
          </div>
        </div>
      )}
    </div>
  );
}
