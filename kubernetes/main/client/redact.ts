import { isRecord } from '@shared/utils/guards';
/**
 * Secrets never leave the worker as values.
 *
 * Every object the renderer can fetch goes through here first, so no path (YAML view, JSON, a future
 * copy button) can skip the mask. A value comes back only from {@link secretValue}, one key at a time,
 * on an explicit request.
 */

export const REDACTED = '<redacted>';

type Obj = Record<string, unknown>;
/** `kubectl apply` keeps the whole manifest, secret values included, in this annotation. */
const LAST_APPLIED = 'kubectl.kubernetes.io/last-applied-configuration';

export function isSecret(object: unknown): boolean {
  return isRecord(object) && object.kind === 'Secret';
}

/**
 * A Secret as an object may leave the worker in a list row or a watch event: the key names stay (a list shows them, as
 * the YAML view does), every value and the last-applied annotation become {@link REDACTED}. Any other object is returned as is.
 */
export function stripSecret<T = unknown>(object: T): T {
  if (!isRecord(object)) return object;
  if (!isSecret(object)) return object;
  const copy: Obj = { ...object };
  for (const field of ['data', 'stringData']) {
    const values = copy[field];
    if (isRecord(values)) {
      copy[field] = Object.fromEntries(Object.keys(values).map(key => [key, REDACTED]));
    }
  }
  if (isRecord(copy.metadata)) {
    const metadata = { ...copy.metadata };
    if (isRecord(metadata.annotations) && LAST_APPLIED in metadata.annotations) {
      metadata.annotations = { ...metadata.annotations, [LAST_APPLIED]: REDACTED };
    }
    copy.metadata = metadata;
  }
  return copy as T;
}

/** A copy of `object` fit to show: a Secret's values masked, bulky server bookkeeping dropped. */
export function toDisplayObject(object: unknown): unknown {
  if (!isRecord(object)) return object;
  const copy: Obj = { ...object };
  const metadata = isRecord(copy.metadata) ? { ...copy.metadata } : undefined;
  if (metadata) {
    // managedFields is most of a YAML's length and not something people read.
    delete metadata.managedFields;
    copy.metadata = metadata;
  }
  if (!isSecret(object)) return copy;

  for (const field of ['data', 'stringData']) {
    const values = copy[field];
    if (isRecord(values)) {
      copy[field] = Object.fromEntries(Object.keys(values).map(key => [key, REDACTED]));
    }
  }
  const annotations =
    metadata && isRecord(metadata.annotations) ? { ...metadata.annotations } : undefined;
  if (metadata && annotations && LAST_APPLIED in annotations) {
    annotations[LAST_APPLIED] = REDACTED;
    metadata.annotations = annotations;
  }
  return copy;
}

/** One value of a Secret, decoded, for an explicit reveal. */
export function secretValue(object: unknown, key: string): string {
  if (!isRecord(object)) throw new Error('That is not a Secret.');
  const data = isRecord(object.data) ? object.data : {};
  const stringData = isRecord(object.stringData) ? object.stringData : {};
  if (typeof data[key] === 'string') return Buffer.from(data[key], 'base64').toString('utf8');
  if (typeof stringData[key] === 'string') return stringData[key];
  throw new Error(`The Secret has no key "${key}".`);
}
