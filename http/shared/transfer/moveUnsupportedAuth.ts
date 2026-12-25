import { isRecord } from '@shared/utils/guards';
import { hasLiteralText } from '@ext/http/shared/variables';

const SENSITIVE_AUTH_NAME = /(?:password|passphrase|secret|token|key|credential)$/i;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

type WalkFrame =
  | { kind: 'record'; source: Record<string, unknown>; target: Record<string, unknown> }
  | { kind: 'array'; source: unknown[]; target: unknown[] };

function isSensitiveName(name: string): boolean {
  return SENSITIVE_AUTH_NAME.test(name.trim());
}

/**
 * Iteratively walks an unsupported auth `original` record, replacing literal secret values in
 * `{ key, value }` entries and sensitive plain properties with `{{name}}` references.
 */
export function moveUnsupportedAuthSecrets(
  original: Record<string, unknown>,
  allocateSecret: (preferredName: string, value: string) => string
): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  const stack: WalkFrame[] = [{ kind: 'record', source: original, target: root }];

  const copyValue = (
    val: unknown,
    assign: (next: unknown) => void,
    pending: WalkFrame[],
    secretKey?: string
  ): void => {
    if (typeof val === 'string' && secretKey && hasLiteralText(val)) {
      assign(`{{${allocateSecret(secretKey, val)}}}`);
    } else if (Array.isArray(val)) {
      const next: unknown[] = [];
      assign(next);
      pending.push({ kind: 'array', source: val, target: next });
    } else if (isRecord(val)) {
      const next: Record<string, unknown> = {};
      assign(next);
      pending.push({ kind: 'record', source: val, target: next });
    } else {
      assign(val);
    }
  };

  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    const pending: WalkFrame[] = [];
    if (frame.kind === 'array') {
      for (const val of frame.source) {
        copyValue(
          val,
          next => {
            frame.target.push(next);
          },
          pending
        );
      }
    } else {
      const { source, target } = frame;
      const isKvPair = typeof source.key === 'string' && Object.hasOwn(source, 'value');
      const kvSecretName =
        isKvPair && isSensitiveName(source.key as string) ? (source.key as string) : undefined;
      for (const prop of Object.keys(source)) {
        if (UNSAFE_KEYS.has(prop) || !Object.hasOwn(source, prop)) continue;
        if (isKvPair && prop === 'key') {
          target.key = source.key;
          continue;
        }
        const secretKey =
          isKvPair && prop === 'value' ? kvSecretName : isSensitiveName(prop) ? prop : undefined;
        copyValue(
          source[prop],
          next => {
            target[prop] = next;
          },
          pending,
          secretKey
        );
      }
    }
    // Push in reverse so the LIFO stack visits children in natural document order.
    for (let i = pending.length - 1; i >= 0; i--) {
      stack.push(pending[i]);
    }
  }
  return root;
}
