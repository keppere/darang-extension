import { useSyncExternalStore } from 'react';
import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Check, Palette } from 'lucide-react';
import { Button, type MenuItem } from '@host/renderer/ui';
import {
  canColorBlock,
  setBlockBackground,
  setBlockTextColor
} from '@ext/notebook/renderer/blockActions';
import { NOTE_COLORS, isNoteColorId, type NoteColorId } from '@ext/notebook/renderer/noteColors';
import {
  loadRecentNoteColors,
  subscribeRecentNoteColors,
  type NoteColorKind
} from '@ext/notebook/renderer/noteColorHistory';

export interface NoteColorSwatchProps {
  kind: NoteColorKind;
  color: NoteColorId | null;
  active?: boolean;
  size?: 'sm' | 'md';
}

export function NoteColorSwatch({
  kind,
  color,
  active = false,
  size = 'sm'
}: NoteColorSwatchProps) {
  const dims = size === 'md' ? 'h-6 w-6 text-xs' : 'h-4.5 w-4.5 text-[11px]';
  const kindClass = kind === 'text' ? 'notebook-color-swatch-text' : 'notebook-color-swatch-bg';
  const activeClass = active ? 'border-accent ring-1 ring-accent' : 'border-border';

  return (
    <span
      aria-hidden="true"
      data-note-swatch={color ?? 'default'}
      className={`${kindClass} ${dims} ${activeClass} inline-flex shrink-0 items-center justify-center rounded-sm border leading-none font-semibold`}
    >
      A
    </span>
  );
}

export interface NotebookColorPickerProps {
  activeTextColor: NoteColorId | null;
  activeBackgroundColor: NoteColorId | null;
  onSelectColor: (kind: NoteColorKind, color: NoteColorId | null) => void;
}

export function NotebookColorPicker({
  activeTextColor,
  activeBackgroundColor,
  onSelectColor
}: NotebookColorPickerProps) {
  const recentColors = useSyncExternalStore(
    subscribeRecentNoteColors,
    loadRecentNoteColors,
    loadRecentNoteColors
  );

  return (
    <div
      data-testid="notebook-color-picker"
      role="menu"
      aria-label="Text and background colors"
      className="flex max-h-[calc(100vh-32px)] w-[236px] flex-col gap-2 overflow-y-auto p-1.5"
    >
      {recentColors.length > 0 && (
        <div className="flex flex-col gap-1">
          <div className="text-text-muted px-1 text-[11px] font-medium">Recently used</div>
          <div className="flex flex-wrap items-center gap-1 px-0.5">
            {recentColors.map(item => {
              const meta = NOTE_COLORS.find(c => c.id === item.color);
              const label = meta
                ? `${meta.label} ${item.kind === 'text' ? 'text' : 'background'}`
                : item.color;
              const isActive =
                item.kind === 'text'
                  ? activeTextColor === item.color
                  : activeBackgroundColor === item.color;
              return (
                <Button
                  key={`${item.kind}-${item.color}`}
                  type="button"
                  variant="ghost"
                  size="sm"
                  role="menuitem"
                  aria-label={`Recent: ${label}`}
                  title={label}
                  data-testid={`note-color-recent-${item.kind}-${item.color}`}
                  className="hover:bg-bg-hover h-7 w-7 p-0"
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => onSelectColor(item.kind, item.color)}
                >
                  <NoteColorSwatch
                    kind={item.kind}
                    color={item.color}
                    active={isActive}
                    size="md"
                  />
                </Button>
              );
            })}
          </div>
        </div>
      )}

      <ColorSection
        title="Text color"
        kind="text"
        activeColor={activeTextColor}
        onSelectColor={color => onSelectColor('text', color)}
      />

      <ColorSection
        title="Background color"
        kind="background"
        activeColor={activeBackgroundColor}
        onSelectColor={color => onSelectColor('background', color)}
      />
    </div>
  );
}

interface ColorSectionProps {
  title: string;
  kind: NoteColorKind;
  activeColor: NoteColorId | null;
  onSelectColor: (color: NoteColorId | null) => void;
}

function ColorSection({ title, kind, activeColor, onSelectColor }: ColorSectionProps) {
  const prefix = kind === 'text' ? 'text' : 'bg';
  const suffix = kind === 'text' ? 'text color' : 'background color';

  return (
    <div className="flex flex-col gap-1">
      <div className="text-text-muted px-1 text-[11px] font-medium">{title}</div>
      <div className="grid grid-cols-2 gap-0.5">
        <ColorOptionButton
          kind={kind}
          color={null}
          label="Default"
          ariaLabel={`Default ${suffix}`}
          testId={`note-color-${prefix}-default`}
          isActive={activeColor === null}
          onClick={() => onSelectColor(null)}
        />
        {NOTE_COLORS.map(meta => (
          <ColorOptionButton
            key={meta.id}
            kind={kind}
            color={meta.id}
            label={meta.label}
            ariaLabel={`${meta.label} ${suffix}`}
            testId={`note-color-${prefix}-${meta.id}`}
            isActive={activeColor === meta.id}
            onClick={() => onSelectColor(meta.id)}
          />
        ))}
      </div>
    </div>
  );
}

function ColorOptionButton({
  kind,
  color,
  label,
  ariaLabel,
  testId,
  isActive,
  onClick
}: {
  kind: NoteColorKind;
  color: NoteColorId | null;
  label: string;
  ariaLabel: string;
  testId: string;
  isActive: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      role="menuitemradio"
      aria-checked={isActive}
      aria-label={ariaLabel}
      data-testid={testId}
      className={`h-7 w-full justify-start gap-1.5 px-1.5 text-xs ${
        isActive ? 'bg-bg-hover text-text-primary' : 'text-text-secondary hover:text-text-primary'
      }`}
      onMouseDown={e => e.preventDefault()}
      onClick={onClick}
    >
      <NoteColorSwatch kind={kind} color={color} active={isActive} />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {isActive && <Check size={11} className="text-accent shrink-0" />}
    </Button>
  );
}

/** Build the `Colour` submenu item for `BlockDragHandle`'s block context menu. */
export function buildBlockColorMenuItem(
  editor: Editor,
  blockNode: ProseMirrorNode,
  resolveTargetPos: () => number | null,
  onRunAction: (action: () => void) => void
): MenuItem {
  const allowColor = canColorBlock(blockNode);
  const activeTextColor = isNoteColorId(blockNode.attrs.blockTextColor)
    ? blockNode.attrs.blockTextColor
    : null;
  const activeBgColor = isNoteColorId(blockNode.attrs.blockBackground)
    ? blockNode.attrs.blockBackground
    : null;

  const runAtResolvedPos = (fn: (pos: number) => void) => {
    const pos = resolveTargetPos();
    if (pos === null) return;
    onRunAction(() => fn(pos));
  };

  const textItems: MenuItem[] = [
    {
      label: 'Default',
      ariaLabel: 'Default text',
      active: activeTextColor === null,
      icon: <NoteColorSwatch kind="text" color={null} active={activeTextColor === null} />,
      onClick: () => runAtResolvedPos(pos => setBlockTextColor(editor, pos, null))
    },
    ...NOTE_COLORS.map(meta => ({
      label: meta.label,
      ariaLabel: meta.label,
      active: activeTextColor === meta.id,
      icon: <NoteColorSwatch kind="text" color={meta.id} active={activeTextColor === meta.id} />,
      onClick: () => runAtResolvedPos(pos => setBlockTextColor(editor, pos, meta.id))
    }))
  ];

  const bgItems: MenuItem[] = [
    {
      label: 'Default',
      ariaLabel: 'Default background',
      active: activeBgColor === null,
      icon: <NoteColorSwatch kind="background" color={null} active={activeBgColor === null} />,
      onClick: () => runAtResolvedPos(pos => setBlockBackground(editor, pos, null))
    },
    ...NOTE_COLORS.map(meta => ({
      label: meta.label,
      ariaLabel: `${meta.label} background`,
      active: activeBgColor === meta.id,
      icon: (
        <NoteColorSwatch kind="background" color={meta.id} active={activeBgColor === meta.id} />
      ),
      onClick: () => runAtResolvedPos(pos => setBlockBackground(editor, pos, meta.id))
    }))
  ];

  return {
    label: 'Colour',
    icon: <Palette size={13} />,
    disabled: !allowColor,
    submenuColumns: 2,
    children: [
      { header: true, label: 'Text color' },
      ...textItems,
      { divider: true },
      { header: true, label: 'Background color' },
      ...bgItems
    ]
  };
}
