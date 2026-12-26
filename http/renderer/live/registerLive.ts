import { useEffect } from 'react';
import { onExtensionEvent } from '@host/renderer/ipc';
import type { RendererContext } from '@host/renderer/lifecycle';
import { followAsking, followLive } from '../request/sends.store';

/** Follows what is being sent, also in a tab that is hidden. */
function LiveSync() {
  useEffect(() => onExtensionEvent('http:live-changed', followLive), []);
  useEffect(() => onExtensionEvent('http:asking-database', followAsking), []);
  return null;
}

export function registerLive(ctx: RendererContext): void {
  ctx.appEffects.register(LiveSync);
}
