import { useEffect } from 'react';
import { onExtensionEvent } from '@host/renderer/ipc';
import type { RendererContext } from '@host/renderer/lifecycle';
import { followLive } from '../request/sends.store';

/** Follows the open connections, also those of a tab that is hidden. */
function LiveSync() {
  useEffect(() => onExtensionEvent('http:live-changed', followLive), []);
  return null;
}

export function registerLive(ctx: RendererContext): void {
  ctx.appEffects.register(LiveSync);
}
