import { isRecord } from '@shared/utils/guards';
import { hasLiteralText } from '@ext/http/shared/variables';
import { UNSAFE_KEYS } from './bounds';
import { isUnsupportedAuthSecretName } from './credentialNames';
import { replaceLiteralStretches, type SecretAllocator } from './secretAllocator';

type WalkFrame =
  | { kind: 'record'; source: Record<string, unknown>; target: Record<string, unknown> }
  | { kind: 'array'; source: unknown[]; target: unknown[]; secretKey?: string };

/**
 * Iteratively walks an unsupported auth `original` record, replacing literal secret values in
 * `{ key, value }` entries, sensitive plain properties, and string arrays under sensitive keys.
 */
export function moveUnsupportedAuthSecrets(
  original: Record<string, unknown>,
  allocator: SecretAllocator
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
      assign(replaceLiteralStretches(val, secretKey, allocator));
    } else if (Array.isArray(val)) {
      const next: unknown[] = [];
      assign(next);
      pending.push({ kind: 'array', source: val, target: next, secretKey });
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
          pending,
          frame.secretKey
        );
      }
    } else {
      const { source, target } = frame;
      const rawKey = source.key;
      const isKvPair = typeof rawKey === 'string' && Object.hasOwn(source, 'value');
      const kvSecretName = isKvPair && isUnsupportedAuthSecretName(rawKey) ? rawKey : undefined;
      for (const prop of Object.keys(source)) {
        if (UNSAFE_KEYS.has(prop) || !Object.hasOwn(source, prop)) continue;
        if (isKvPair && prop === 'key') {
          target.key = rawKey;
          continue;
        }
        const secretKey =
          isKvPair && prop === 'value'
            ? kvSecretName
            : isUnsupportedAuthSecretName(prop)
              ? prop
              : undefined;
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
