import { isRecord } from '@shared/utils/guards';
// The pods an object stands for, as the label selector `kubectl get pods -l` takes. Used for the merged log of a
// Deployment, StatefulSet, DaemonSet, ReplicaSet, Job or Service.

interface Expression {
  key?: unknown;
  operator?: unknown;
  values?: unknown;
}

/** Characters a label selector can hold; main checks a selector from the page against this. */
export const LABEL_SELECTOR_PATTERN = /^[A-Za-z0-9_.\-/=!,() ]{1,2000}$/;

function expression(e: Expression): string | undefined {
  if (typeof e.key !== 'string') return undefined;
  const values = Array.isArray(e.values) ? e.values.map(String).join(',') : '';
  switch (e.operator) {
    case 'In':
    case 'NotIn':
      // The API refuses an empty list for these.
      if (values === '') return undefined;
      return `${e.key} ${e.operator === 'In' ? 'in' : 'notin'} (${values})`;
    case 'Exists':
      return e.key;
    case 'DoesNotExist':
      return `!${e.key}`;
    default:
      return undefined;
  }
}

/**
 * The selector of a workload (`spec.selector.matchLabels` and `matchExpressions`) or a Service (`spec.selector`,
 * a plain map). Undefined when the object selects nothing, or is not something that does.
 */
export function labelSelectorOf(object: unknown): string | undefined {
  if (!isRecord(object) || !isRecord(object.spec) || !isRecord(object.spec.selector))
    return undefined;
  const selector = object.spec.selector;
  const isService = object.kind === 'Service';
  const parts: string[] = [];
  const labels = isService ? selector : isRecord(selector.matchLabels) ? selector.matchLabels : {};
  for (const [key, value] of Object.entries(labels)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      parts.push(`${key}=${value}`);
    }
  }
  if (!isService && Array.isArray(selector.matchExpressions)) {
    for (const e of selector.matchExpressions) {
      const text = isRecord(e) ? expression(e) : undefined;
      if (text) parts.push(text);
    }
  }
  return parts.length > 0 ? parts.join(',') : undefined;
}
