import type { KubeObjectRef, KubeTableResult } from '@ext/kubernetes/shared/types';

/**
 * What an object page remembers while it is not mounted. Only a few tabs stay mounted (`useHotTabs`), so a tab that went cold is built
 * again when it comes back: without this it starts empty and reads the object again before it can draw anything. With it, the page
 * paints the last object and events it had at once and the fresh read replaces them behind it, and the page is where the person left it
 * (scrolled, with the same sections folded).
 *
 * Module state on purpose: it has to outlive the page. Secret values never get here (the worker masks them before they reach the
 * renderer, and a revealed value lives in the page's own state).
 */

interface Cached {
  object: Record<string, unknown>;
  events?: KubeTableResult;
}

/** Most objects kept. The oldest goes first, so a long session does not hold every object it ever opened. */
const LIMIT = 64;
const objects = new Map<string, Cached>();

/** One object of one cluster: the cluster first, so a closed cluster can forget its objects. */
export function objectCacheKey(clusterId: string, ref: KubeObjectRef): string {
  return [clusterId, ref.group, ref.version, ref.resource, ref.namespace ?? '', ref.name].join(
    '\u0000'
  );
}

export function readCachedObject(key: string): Cached | undefined {
  return objects.get(key);
}

function put(key: string, next: Cached): void {
  // Re-inserted, so the Map's order is the order of use.
  objects.delete(key);
  objects.set(key, next);
  if (objects.size > LIMIT) objects.delete(objects.keys().next().value as string);
}

export function rememberObject(key: string, object: Record<string, unknown>): void {
  put(key, { ...objects.get(key), object });
}

/** Events belong to a cached object; they are not kept alone. */
export function rememberEvents(key: string, events: KubeTableResult): void {
  const cached = objects.get(key);
  if (cached) put(key, { ...cached, events });
}

export function forgetCachedObject(key: string): void {
  objects.delete(key);
}

/** Everything of one cluster (it was closed or removed). */
export function forgetCachedObjects(clusterId: string): void {
  const prefix = `${clusterId}\u0000`;
  for (const key of [...objects.keys()]) if (key.startsWith(prefix)) objects.delete(key);
}

// ── Where the person was in a tab ──────────────────────────────────────────────────────────────────────────────────────────────

interface ViewState {
  /** The scroll offset of each view of the page (`overview`, `yaml`…). */
  scroll: Record<string, number>;
  /** The Overview's folded and unfolded groups. */
  collapsed: Record<string, boolean>;
}

const views = new Map<string, ViewState>();
const NO_COLLAPSED: Record<string, boolean> = {};

export const savedScroll = (tabId: string, view: string): number =>
  views.get(tabId)?.scroll[view] ?? 0;

export function saveScroll(tabId: string, view: string, top: number): void {
  const state = views.get(tabId) ?? { scroll: {}, collapsed: NO_COLLAPSED };
  views.set(tabId, { ...state, scroll: { ...state.scroll, [view]: top } });
}

export const savedCollapsed = (tabId: string): Record<string, boolean> =>
  views.get(tabId)?.collapsed ?? NO_COLLAPSED;

export function saveCollapsed(tabId: string, collapsed: Record<string, boolean>): void {
  const state = views.get(tabId) ?? { scroll: {}, collapsed: NO_COLLAPSED };
  views.set(tabId, { ...state, collapsed });
}

/** The tab is closed. */
export function forgetViewState(tabId: string): void {
  views.delete(tabId);
}

/** Tests only: start from nothing. */
export function resetObjectViewCache(): void {
  objects.clear();
  views.clear();
}
