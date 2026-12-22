// ──────────────────────────────────────────────
// Extension activation events (docs/ARCHITECTURE_PLAN.md §3.4, B3).
// ──────────────────────────────────────────────

export const ACTIVATION_EVENT_PREFIXES = [
  'onConnectionKind',
  'onDialect',
  'onTabKind',
  'onLauncher',
  'onDocumentKind'
] as const;

export type ActivationEventPrefix = (typeof ACTIVATION_EVENT_PREFIXES)[number];

/**
 * When an extension activates: at boot (`startup`), or on the first matching runtime event.
 * A manifest that omits `activation` defaults to `['startup']` so older packages keep working.
 */
export type ActivationEvent = 'startup' | `${ActivationEventPrefix}:${string}`;

const EVENT_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;
const EVENT_RE = new RegExp(
  `^(?:startup|(${ACTIVATION_EVENT_PREFIXES.join('|')}):([a-z][a-z0-9-]{0,63}))$`
);

const DEFAULT_ACTIVATION: readonly ActivationEvent[] = ['startup'];

/** Type guard for a valid activation event string. */
export function isActivationEvent(value: unknown): value is ActivationEvent {
  return typeof value === 'string' && EVENT_RE.test(value);
}

/** Builds a typed activation event for a prefixed event kind and id. */
export function activationEvent(prefix: ActivationEventPrefix, id: string): ActivationEvent {
  if (!EVENT_ID_RE.test(id)) {
    throw new Error(`Invalid activation event target id "${id}".`);
  }
  return `${prefix}:${id}`;
}

/** Validation problems for a manifest's `activation` field (empty when omitted or valid). */
export function activationProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length === 0) return ['invalid activation'];
  if (!value.every(isActivationEvent) || new Set(value).size !== value.length) {
    return ['invalid activation'];
  }
  return [];
}

/** Effective activation events for a manifest; omitting `activation` means `['startup']`. */
export function effectiveActivationEvents(manifest: {
  readonly activation?: readonly ActivationEvent[];
}): readonly ActivationEvent[] {
  return manifest.activation ?? DEFAULT_ACTIVATION;
}

/** True when the manifest activates during app boot. */
export function activatesOnStartup(manifest: {
  readonly activation?: readonly ActivationEvent[];
}): boolean {
  return effectiveActivationEvents(manifest).includes('startup');
}

/** True when `event` activates this manifest. */
export function matchesActivationEvent(
  manifest: { readonly activation?: readonly ActivationEvent[] },
  event: ActivationEvent
): boolean {
  return effectiveActivationEvents(manifest).includes(event);
}
