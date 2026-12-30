import { useEffect } from 'react';
import { X } from 'lucide-react';
import { useStore } from 'zustand';
import { Button } from '@host/renderer/ui';
import type { WhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import type { InteractionStoreApi } from './interactionStore';

export interface WhiteboardNoticeProps {
  session: WhiteboardSession;
  interactionStore: InteractionStoreApi;
}

/** Says why something the user did was not done. It stays until it is dismissed or the board changes. */
export function WhiteboardNotice({ session, interactionStore }: WhiteboardNoticeProps) {
  const notice = useStore(interactionStore, state => state.notice);
  useEffect(
    () => session.subscribeRefused(problem => interactionStore.getState().setNotice(problem)),
    [session, interactionStore]
  );
  if (notice === undefined) return null;
  return (
    <div
      role="alert"
      data-testid="whiteboard-notice"
      className="bg-warning-subtle border-warning-border text-text-primary absolute top-12 left-1/2 z-20 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-2 rounded-md border px-3 py-1.5 text-xs shadow-lg"
    >
      <span>{notice}</span>
      <Button
        variant="ghost"
        size="sm"
        aria-label="Dismiss"
        onPointerDown={event => event.preventDefault()}
        onMouseDown={event => event.preventDefault()}
        onClick={() => interactionStore.getState().setNotice(undefined)}
      >
        <X size={12} />
      </Button>
    </div>
  );
}
