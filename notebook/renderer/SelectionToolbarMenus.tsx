import { useState } from 'react';
import type { Editor } from '@tiptap/core';
import { Bold, ChevronDown, Code, Italic, Link2, Strikethrough, Unlink } from 'lucide-react';
import { Button, Input } from '@host/renderer/ui';
import { turnSelectionInto, type BlockTurnIntoKind } from '@ext/notebook/renderer/blockActions';
import type { NoteColorId } from '@ext/notebook/renderer/noteColors';
import type { NoteColorKind } from '@ext/notebook/renderer/noteColorHistory';
import { NotebookColorPicker } from '@ext/notebook/renderer/NotebookColorPicker';

interface TurnIntoOption {
  id: BlockTurnIntoKind;
  label: string;
}

const TURN_INTO_OPTIONS: TurnIntoOption[] = [
  { id: 'paragraph', label: 'Text' },
  { id: 'h1', label: 'Heading 1' },
  { id: 'h2', label: 'Heading 2' },
  { id: 'h3', label: 'Heading 3' },
  { id: 'bulletList', label: 'Bulleted list' },
  { id: 'orderedList', label: 'Numbered list' },
  { id: 'taskList', label: 'To-do list' },
  { id: 'blockquote', label: 'Quote' },
  { id: 'codeBlock', label: 'Code block' }
];

const MARK_BUTTONS = [
  {
    key: 'isBold',
    label: 'Bold',
    testId: 'toolbar-bold',
    icon: <Bold size={13} />,
    toggle: (ed: Editor) => ed.chain().focus().toggleBold().run()
  },
  {
    key: 'isItalic',
    label: 'Italic',
    testId: 'toolbar-italic',
    icon: <Italic size={13} />,
    toggle: (ed: Editor) => ed.chain().focus().toggleItalic().run()
  },
  {
    key: 'isStrike',
    label: 'Strikethrough',
    testId: 'toolbar-strike',
    icon: <Strikethrough size={13} />,
    toggle: (ed: Editor) => ed.chain().focus().toggleStrike().run()
  },
  {
    key: 'isCode',
    label: 'Inline code',
    testId: 'toolbar-code',
    icon: <Code size={13} />,
    toggle: (ed: Editor) => ed.chain().focus().toggleCode().run()
  }
] as const;

function computeDropdownPlacement(triggerEl: HTMLElement | null, minHeight: number) {
  if (!triggerEl) return { openAbove: false, alignRight: false };
  const rect = triggerEl.getBoundingClientRect();
  const spaceBelow = window.innerHeight - rect.bottom;
  return {
    openAbove: spaceBelow < minHeight && rect.top > spaceBelow,
    alignRight: rect.left + 240 > window.innerWidth - 8
  };
}

export interface TurnIntoDropdownProps {
  editor: Editor;
  blockLabel: string;
  open: boolean;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onToggle: () => void;
  onClose: () => void;
}

export function TurnIntoDropdown({
  editor,
  blockLabel,
  open,
  triggerRef,
  onToggle,
  onClose
}: TurnIntoDropdownProps) {
  const [openAbove, setOpenAbove] = useState(false);

  const handleToggle = () => {
    if (!open) setOpenAbove(computeDropdownPlacement(triggerRef.current, 240).openAbove);
    onToggle();
  };

  return (
    <div className="relative">
      <Button
        ref={triggerRef}
        type="button"
        variant="ghost"
        size="sm"
        data-testid="toolbar-turn-into"
        aria-haspopup="menu"
        aria-expanded={open}
        className="text-text-primary h-6 gap-1 px-2 text-xs font-medium"
        onMouseDown={e => e.preventDefault()}
        onClick={handleToggle}
      >
        <span>{blockLabel}</span>
        <ChevronDown size={12} />
      </Button>

      {open && (
        <div
          role="menu"
          data-testid="toolbar-turn-into-menu"
          className={`bg-bg-elevated border-border absolute left-0 z-10 flex max-h-[240px] min-w-[150px] flex-col gap-0.5 overflow-y-auto rounded-md border p-1 shadow-lg ${
            openAbove ? 'bottom-full mb-1' : 'top-full mt-1'
          }`}
        >
          {TURN_INTO_OPTIONS.map(opt => (
            <Button
              key={opt.id}
              type="button"
              variant="ghost"
              size="sm"
              role="menuitem"
              data-testid={`turn-into-${opt.id}`}
              className="text-text-secondary hover:text-text-primary h-6 w-full justify-start px-2 text-xs"
              onMouseDown={e => e.preventDefault()}
              onClick={() => {
                turnSelectionInto(editor, opt.id);
                onClose();
              }}
            >
              {opt.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

export interface LinkEditorRowProps {
  inputRef: React.RefObject<HTMLInputElement | null>;
  linkUrl: string;
  linkError: string | null;
  hasExistingLink: boolean;
  onUrlChange: (url: string) => void;
  onApply: () => void;
  onRemove: () => void;
  onCancel: () => void;
}

export function LinkEditorRow({
  inputRef,
  linkUrl,
  linkError,
  hasExistingLink,
  onUrlChange,
  onApply,
  onRemove,
  onCancel
}: LinkEditorRowProps) {
  return (
    <div className="border-border flex flex-col gap-1 border-t pt-1.5">
      <div className="flex flex-wrap items-center gap-1">
        <Input
          ref={inputRef}
          bare
          type="url"
          aria-label="Link URL"
          data-testid="toolbar-link-input"
          placeholder="https://example.com"
          value={linkUrl}
          onChange={e => onUrlChange(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onApply();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
            }
          }}
          className="bg-bg-base border-border h-6 w-[200px] max-w-full min-w-0 flex-1 px-2 font-sans text-xs"
        />
        <Button
          type="button"
          variant="primary"
          size="sm"
          data-testid="toolbar-link-apply"
          className="h-6 px-2 text-xs"
          onMouseDown={e => e.preventDefault()}
          onClick={onApply}
        >
          Apply
        </Button>
        {hasExistingLink && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="Remove link"
            data-testid="toolbar-link-remove"
            className="h-6 px-1.5 text-xs"
            onMouseDown={e => e.preventDefault()}
            onClick={onRemove}
          >
            <Unlink size={12} />
          </Button>
        )}
      </div>
      {linkError && (
        <span role="alert" className="text-error px-0.5 text-[11px]">
          {linkError}
        </span>
      )}
    </div>
  );
}

export interface FormatButtonsProps {
  editor: Editor;
  isBold: boolean;
  isItalic: boolean;
  isStrike: boolean;
  isCode: boolean;
  isLink: boolean;
  onToggleLinkEditor: () => void;
}

export function FormatMarkButtons({
  editor,
  isBold,
  isItalic,
  isStrike,
  isCode,
  isLink,
  onToggleLinkEditor
}: FormatButtonsProps) {
  const activeMap = { isBold, isItalic, isStrike, isCode };
  const buttonClass = (active: boolean) =>
    `h-6 px-2 text-xs ${
      active
        ? 'bg-accent-subtle text-accent border-accent-border'
        : 'text-text-secondary hover:text-text-primary'
    }`;

  return (
    <>
      {MARK_BUTTONS.map(item => {
        const active = activeMap[item.key];
        return (
          <Button
            key={item.key}
            type="button"
            variant="ghost"
            size="sm"
            aria-label={item.label}
            aria-pressed={active}
            data-testid={item.testId}
            className={buttonClass(active)}
            onMouseDown={e => e.preventDefault()}
            onClick={() => item.toggle(editor)}
          >
            {item.icon}
          </Button>
        );
      })}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label="Link"
        aria-pressed={isLink}
        data-testid="toolbar-link"
        className={buttonClass(isLink)}
        onMouseDown={e => e.preventDefault()}
        onClick={onToggleLinkEditor}
      >
        <Link2 size={13} />
      </Button>
    </>
  );
}

export interface ColorDropdownProps {
  activeTextColor: NoteColorId | null;
  activeBackgroundColor: NoteColorId | null;
  open: boolean;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onToggle: () => void;
  onSelectColor: (kind: NoteColorKind, color: NoteColorId | null) => void;
}

export function ColorDropdown({
  activeTextColor,
  activeBackgroundColor,
  open,
  triggerRef,
  onToggle,
  onSelectColor
}: ColorDropdownProps) {
  const [openAbove, setOpenAbove] = useState(false);
  const [alignRight, setAlignRight] = useState(false);

  const handleToggle = () => {
    if (!open) {
      const placement = computeDropdownPlacement(triggerRef.current, 340);
      setOpenAbove(placement.openAbove);
      setAlignRight(placement.alignRight);
    }
    onToggle();
  };

  const hasColor = activeTextColor !== null || activeBackgroundColor !== null;

  return (
    <div className="relative">
      <Button
        ref={triggerRef}
        type="button"
        variant="ghost"
        size="sm"
        aria-label="Color"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="toolbar-color"
        className={`h-6 gap-0.5 px-1.5 text-xs ${
          hasColor || open
            ? 'bg-accent-subtle text-text-primary border-accent-border'
            : 'text-text-secondary hover:text-text-primary'
        }`}
        onMouseDown={e => e.preventDefault()}
        onClick={handleToggle}
      >
        <span
          data-note-swatch={activeBackgroundColor ?? 'default'}
          className="notebook-color-swatch-bg inline-flex h-4 w-4 items-center justify-center rounded-sm"
        >
          <span
            data-note-swatch={activeTextColor ?? 'default'}
            className="notebook-color-swatch-text text-xs leading-none font-semibold"
          >
            A
          </span>
        </span>
        <ChevronDown size={11} />
      </Button>

      {open && (
        <div
          className={`bg-bg-elevated border-border absolute z-20 rounded-md border shadow-lg ${
            openAbove ? 'bottom-full mb-1' : 'top-full mt-1'
          } ${alignRight ? 'right-0' : 'left-0'}`}
        >
          <NotebookColorPicker
            activeTextColor={activeTextColor}
            activeBackgroundColor={activeBackgroundColor}
            onSelectColor={onSelectColor}
          />
        </div>
      )}
    </div>
  );
}
