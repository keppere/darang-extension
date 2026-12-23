import { Button } from '@host/renderer/ui';
import type { MenuItem } from '@host/renderer/ui';
import type { ActionRegistry } from '@ext/whiteboard/renderer/actions/registry';
import type {
  CanvasSize,
  EditorContext,
  EditorMode,
  ViewportState
} from '@ext/whiteboard/renderer/core/editorContext';
import type { WhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import type { ToolRegistry } from '@ext/whiteboard/renderer/tools/registry';
import type { InteractionStoreApi } from './interactionStore';
import { WhiteboardToolbar } from './WhiteboardToolbar';
import { WhiteboardZoomControl } from './WhiteboardZoomControl';

export interface WhiteboardBottomDockProps {
  session: WhiteboardSession;
  tools: ToolRegistry;
  actions: ActionRegistry;
  ctx: EditorContext;
  interactionStore: InteractionStoreApi;
  mode: EditorMode;
  viewport: ViewportState;
  canvasSize: CanvasSize;
  elementsCount: number;
  allowNavigation: boolean;
  showBackToContent: boolean;
  moreMenuItems?: MenuItem[];
  onFocusCanvas: () => void;
  onBackToContent: () => void;
}

/**
 * Floating bottom dock holding Back to content, zoom controls, and the centered toolbar.
 * Uses container queries so narrow boards stack the zoom controls above the toolbar instead of overlapping.
 */
export function WhiteboardBottomDock({
  session,
  tools,
  actions,
  ctx,
  interactionStore,
  mode,
  viewport,
  canvasSize,
  elementsCount,
  allowNavigation,
  showBackToContent,
  moreMenuItems,
  onFocusCanvas,
  onBackToContent
}: WhiteboardBottomDockProps) {
  return (
    <div
      data-testid="whiteboard-bottom-dock"
      className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex flex-col items-center gap-2"
    >
      {showBackToContent && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="bg-bg-elevated! pointer-events-auto shadow-lg"
          data-testid="wb-back-to-content"
          onClick={onBackToContent}
        >
          Back to content
        </Button>
      )}

      <div className="flex w-full flex-col items-start gap-2 @[840px]:relative @[840px]:flex-row @[840px]:items-end @[840px]:justify-center">
        {allowNavigation && (
          <div className="@[840px]:absolute @[840px]:bottom-0 @[840px]:left-0">
            <WhiteboardZoomControl
              session={session}
              viewport={viewport}
              canvasSize={canvasSize}
              elementsCount={elementsCount}
              allowNavigation={allowNavigation}
              onFocusCanvas={onFocusCanvas}
            />
          </div>
        )}

        <div className="flex w-full justify-center @[840px]:w-auto">
          <WhiteboardToolbar
            session={session}
            tools={tools}
            actions={actions}
            ctx={ctx}
            interactionStore={interactionStore}
            mode={mode}
            moreMenuItems={moreMenuItems}
            onFocusCanvas={onFocusCanvas}
          />
        </div>
      </div>
    </div>
  );
}
