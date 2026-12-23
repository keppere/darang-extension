import type React from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  CheckSquare,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Group,
  Maximize2,
  Redo2,
  Scissors,
  Trash2,
  Undo2,
  Ungroup,
  type LucideIcon
} from 'lucide-react';
import { ContextMenu, type MenuItem } from '@host/renderer/ui';
import type { ActionRegistry } from '@ext/whiteboard/renderer/actions/registry';
import { formatShortcut } from '@ext/whiteboard/renderer/actions/shortcuts';
import type { ActionDefinition } from '@ext/whiteboard/renderer/actions/types';
import type { EditorContext, EditorMode } from '@ext/whiteboard/renderer/core/editorContext';

const CONTEXT_ACTION_ICONS: Readonly<Record<string, LucideIcon>> = {
  undo: Undo2,
  redo: Redo2,
  copy: Copy,
  cut: Scissors,
  paste: ClipboardPaste,
  duplicate: CopyPlus,
  delete: Trash2,
  'select-all': CheckSquare,
  group: Group,
  ungroup: Ungroup,
  'bring-to-front': ArrowUpToLine,
  'bring-forward': ArrowUp,
  'send-backward': ArrowDown,
  'send-to-back': ArrowDownToLine,
  'zoom-fit': Maximize2,
  'zoom-selection': Maximize2,
  'zoom-reset': Maximize2
};

const ACTION_GROUP_KEY: Readonly<Record<string, string>> = {
  undo: 'history',
  redo: 'history',
  cut: 'clipboard',
  copy: 'clipboard',
  paste: 'clipboard',
  duplicate: 'clipboard',
  delete: 'clipboard',
  'select-all': 'selection',
  group: 'structure',
  ungroup: 'structure',
  'bring-to-front': 'layer',
  'bring-forward': 'layer',
  'send-backward': 'layer',
  'send-to-back': 'layer',
  'zoom-reset': 'navigation',
  'zoom-fit': 'navigation',
  'zoom-selection': 'navigation'
};

export interface WhiteboardContextMenuProps {
  x: number;
  y: number;
  actions: ActionRegistry;
  ctx: EditorContext;
  mode: EditorMode;
  onClose: () => void;
  finalFocus?: boolean | React.RefObject<HTMLElement | null>;
}

/** Build `MenuItem[]` purely from the action registry (view mode shows navigation only). */
export function buildContextMenuItems(
  actions: ActionRegistry,
  ctx: EditorContext,
  mode: EditorMode
): MenuItem[] {
  const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
  const candidates = actions.list().filter(action => {
    if (!action.surfaces.includes('contextMenu')) return false;
    if (mode === 'view' && !action.allowInViewMode) return false;
    return true;
  });

  const items: MenuItem[] = [];
  let prevGroup: string | undefined;

  for (const action of candidates) {
    const group = ACTION_GROUP_KEY[action.id] ?? 'other';
    if (prevGroup !== undefined && group !== prevGroup) {
      items.push({ divider: true });
    }
    prevGroup = group;

    items.push(toMenuItem(action, ctx, isMac));
  }

  return items;
}

function toMenuItem(action: ActionDefinition, ctx: EditorContext, isMac: boolean): MenuItem {
  const Icon = CONTEXT_ACTION_ICONS[action.id];
  const rawShortcut = action.shortcuts?.[0] ?? action.displayShortcuts?.[0];
  const formattedShortcut = rawShortcut ? formatShortcut(rawShortcut, isMac) : undefined;
  const label = formattedShortcut ? `${action.label} (${formattedShortcut})` : action.label;

  return {
    label,
    ariaLabel: action.label,
    icon: Icon ? <Icon size={13} /> : undefined,
    danger: action.id === 'delete',
    disabled: !action.isEnabled(ctx),
    active: action.isChecked ? action.isChecked(ctx) : undefined,
    onClick: () => action.run(ctx)
  };
}

/** Registry-driven right-click context menu for `<Whiteboard>`. */
export function WhiteboardContextMenu({
  x,
  y,
  actions,
  ctx,
  mode,
  onClose,
  finalFocus
}: WhiteboardContextMenuProps) {
  const items = buildContextMenuItems(actions, ctx, mode);
  const hasEnabledItem = items.some(item => !item.divider && !item.disabled);
  if (items.length === 0 || (mode === 'view' && !hasEnabledItem)) return null;

  return <ContextMenu x={x} y={y} items={items} onClose={onClose} finalFocus={finalFocus} />;
}
