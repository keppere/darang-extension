import type { RendererContext } from '@host/renderer/lifecycle';
import { ScriptReviewHost } from './ScriptReviewHost';

/** The question about scripts from elsewhere, for every place that sends. */
export function registerScripts(ctx: RendererContext): void {
  ctx.appEffects.register(ScriptReviewHost);
}
