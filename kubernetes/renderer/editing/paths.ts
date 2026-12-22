import type { EditPath } from '../overview/types';

export { valueAtPath as readAt } from '../overview/editHelpers';

/**
 * Stable string representation for an EditPath (e.g. `spec.template.spec.containers[name=app].image`, `spec.ports[0].port`).
 * Used as the draft entry's map key.
 */
export function pathKey(path: EditPath): string {
  let result = '';
  for (const step of path) {
    if (typeof step === 'string') {
      if (result.length > 0) {
        result += '.' + step;
      } else {
        result = step;
      }
    } else if (typeof step === 'number') {
      result += `[${step}]`;
    } else {
      result += `[${step.key}=${String(step.value)}]`;
    }
  }
  return result;
}
