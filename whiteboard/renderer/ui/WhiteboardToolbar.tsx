import { useEffect, useRef, useState } from 'react';
import {
  CheckSquare,
  Circle,
  Diamond,
  Eraser,
  Hand,
  Lock,
  Minus,
  MoreVertical,
  MousePointer2,
  MoveRight,
  Pencil,
  PencilRuler,
  Redo2,
  Shapes,
  Square,
  Trash2,
  Type,
  Undo2,
  Unlock,
  type LucideIcon
} from 'lucide-react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { Button, ContextMenu, type MenuItem, Tooltip } from '@host/renderer/ui';
import type { ActionRegistry } from '@ext/whiteboard/renderer/actions/registry';
import { formatShortcut } from '@ext/whiteboard/renderer/actions/shortcuts';
import type { EditorContext, EditorMode } from '@ext/whiteboard/renderer/core/editorContext';
import type { WhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import type { ToolRegistry } from '@ext/whiteboard/renderer/tools/registry';
import type { InteractionStoreApi } from './interactionStore';

const TOOL_ICONS: Readonly<Record<string, LucideIcon>> = {
  select: MousePointer2,
  hand: Hand,
  rectangle: Square,
  diamond: Diamond,
  ellipse: Circle,
  line: Minus,
  arrow: MoveRight,
  draw: Pencil,
  pen: Pencil,
  'draw-to-shape': PencilRuler,
  freedraw: Pencil,
  text: Type,
  eraser: Eraser
};

const ACTION_ICONS: Readonly<Record<string, LucideIcon>> = {
  undo: Undo2,
  redo: Redo2,
  delete: Trash2
};

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
}

function getActionIcon(actionId: string, checked: boolean | undefined): LucideIcon {
  if (actionId === 'tool-lock') {
    return checked ? Lock : Unlock;
  }
  return ACTION_ICONS[actionId] ?? CheckSquare;
}

export interface WhiteboardToolbarProps {
  session: WhiteboardSession;
  tools: ToolRegistry;
  actions: ActionRegistry;
  ctx: EditorContext;
  interactionStore: InteractionStoreApi;
  mode: EditorMode;
  moreMenuItems?: MenuItem[];
  onFocusCanvas: () => void;
}

/** Registry-driven floating icon toolbar rendering tools, actions, and an optional overflow menu. */
export function WhiteboardToolbar({
  session,
  tools,
  actions,
  ctx,
  interactionStore,
  mode,
  moreMenuItems,
  onFocusCanvas
}: WhiteboardToolbarProps) {
  const { activeToolId } = useStore(
    interactionStore,
    useShallow(state => ({
      activeToolId: state.activeToolId,
      toolLocked: state.toolLocked,
      selection: state.selection
    }))
  );

  const [, setSessionTick] = useState(0);
  useEffect(() => {
    return session.subscribe(() => {
      setSessionTick(tick => tick + 1);
    });
  }, [session]);

  const [moreMenuPos, setMoreMenuPos] = useState<{ x: number; y: number } | null>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const suppressNextMoreOpenRef = useRef(false);

  const isMac = isMacPlatform();
  const toolList = tools.list();
  const toolbarActions = actions.list().filter(action => action.surfaces.includes('toolbar'));
  const hasMoreItems = Boolean(moreMenuItems && moreMenuItems.length > 0);

  return (
    <>
      <div
        role="toolbar"
        aria-label="Whiteboard tools"
        data-testid="whiteboard-toolbar"
        className="bg-bg-elevated border-border pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-lg border px-1.5 py-1 shadow-lg"
      >
        {toolList.map(tool => {
          const allowed = mode === 'edit' || Boolean(tool.allowInViewMode);
          const isSelected = activeToolId === tool.id;
          const shortcutHint = tool.shortcuts[0]
            ? formatShortcut(tool.shortcuts[0], isMac)
            : undefined;
          const tooltipText = shortcutHint ? `${tool.label} (${shortcutHint})` : tool.label;
          const Icon = TOOL_ICONS[tool.id] ?? Shapes;

          return (
            <Tooltip key={tool.id} content={tooltipText} side="top">
              <span className="inline-flex">
                <Button
                  type="button"
                  variant={isSelected ? 'primary' : 'ghost'}
                  size="sm"
                  className="h-7! w-7! p-0!"
                  disabled={!allowed}
                  aria-label={tool.label}
                  aria-pressed={isSelected}
                  data-testid={`wb-tool-${tool.id}`}
                  icon={<Icon size={15} />}
                  onClick={event => {
                    ctx.setActiveTool(tool.id);
                    if (event.detail > 0) onFocusCanvas();
                  }}
                />
              </span>
            </Tooltip>
          );
        })}

        {toolbarActions.length > 0 && <div className="bg-border mx-0.5 h-4 w-px shrink-0" />}

        {toolbarActions.map(action => {
          const enabled = action.isEnabled(ctx);
          const checked = action.isChecked ? action.isChecked(ctx) : undefined;
          const shortcutHint = action.shortcuts?.[0]
            ? formatShortcut(action.shortcuts[0], isMac)
            : undefined;
          const tooltipText = shortcutHint ? `${action.label} (${shortcutHint})` : action.label;
          const Icon = getActionIcon(action.id, checked);

          return (
            <Tooltip key={action.id} content={tooltipText} side="top">
              <span className="inline-flex">
                <Button
                  type="button"
                  variant={checked ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-7! w-7! p-0!"
                  disabled={!enabled}
                  aria-label={action.label}
                  aria-pressed={checked}
                  data-testid={`wb-action-${action.id}`}
                  icon={<Icon size={15} />}
                  onClick={event => {
                    action.run(ctx);
                    if (event.detail > 0) onFocusCanvas();
                  }}
                />
              </span>
            </Tooltip>
          );
        })}

        {hasMoreItems && (
          <>
            <div className="bg-border mx-0.5 h-4 w-px shrink-0" />
            <Tooltip content="More" side="top">
              <span className="inline-flex">
                <Button
                  ref={moreButtonRef}
                  type="button"
                  variant="icon"
                  size="sm"
                  className="h-7! w-7!"
                  aria-label="More"
                  aria-haspopup="menu"
                  aria-expanded={moreMenuPos !== null}
                  data-testid="wb-more"
                  icon={<MoreVertical size={15} />}
                  onPointerDown={() => {
                    // Base UI dismisses on outside pointerdown before click; remember open state so a second click toggles closed.
                    suppressNextMoreOpenRef.current = moreMenuPos !== null;
                  }}
                  onClick={() => {
                    if (suppressNextMoreOpenRef.current) {
                      suppressNextMoreOpenRef.current = false;
                      setMoreMenuPos(null);
                      onFocusCanvas();
                      return;
                    }
                    const rect = moreButtonRef.current?.getBoundingClientRect();
                    if (!rect) return;
                    setMoreMenuPos({ x: rect.right, y: rect.top });
                  }}
                />
              </span>
            </Tooltip>
          </>
        )}
      </div>

      {moreMenuPos && moreMenuItems && moreMenuItems.length > 0 && (
        <ContextMenu
          x={moreMenuPos.x}
          y={moreMenuPos.y}
          items={moreMenuItems}
          side="top"
          finalFocus={false}
          onClose={reason => {
            setMoreMenuPos(null);
            if (reason === 'escape-key') {
              onFocusCanvas();
            }
          }}
        />
      )}
    </>
  );
}
