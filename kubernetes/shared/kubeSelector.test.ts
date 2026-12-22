import { describe, it, expect } from 'vitest';
import { LABEL_SELECTOR_PATTERN, labelSelectorOf } from './kubeSelector';

describe('labelSelectorOf', () => {
  it('reads matchLabels and every kind of expression', () => {
    expect(
      labelSelectorOf({
        kind: 'Deployment',
        spec: {
          selector: {
            matchLabels: { app: 'web', tier: 'front' },
            matchExpressions: [
              { key: 'env', operator: 'In', values: ['prod', 'stage'] },
              { key: 'canary', operator: 'NotIn', values: ['true'] },
              { key: 'owned', operator: 'Exists' },
              { key: 'legacy', operator: 'DoesNotExist' }
            ]
          }
        }
      })
    ).toBe('app=web,tier=front,env in (prod,stage),canary notin (true),owned,!legacy');
  });

  it('reads a Service selector, which is a plain map', () => {
    expect(labelSelectorOf({ kind: 'Service', spec: { selector: { app: 'db' } } })).toBe('app=db');
    // A map that happens to hold "matchLabels" is a label of that name on a Service, not a nested selector.
    expect(labelSelectorOf({ kind: 'Service', spec: { selector: { matchLabels: 'x' } } })).toBe(
      'matchLabels=x'
    );
  });

  it('is undefined for what selects nothing', () => {
    expect(labelSelectorOf(null)).toBeUndefined();
    expect(labelSelectorOf({ kind: 'Pod', spec: {} })).toBeUndefined();
    expect(labelSelectorOf({ kind: 'Service', spec: {} })).toBeUndefined();
    expect(
      labelSelectorOf({ kind: 'Deployment', spec: { selector: { matchLabels: {} } } })
    ).toBeUndefined();
    expect(
      labelSelectorOf({
        kind: 'Deployment',
        spec: { selector: { matchExpressions: [{ key: 'a', operator: 'Weird' }] } }
      })
    ).toBeUndefined();
  });

  it('takes numbers and booleans as the labels they are, and skips an empty In', () => {
    expect(
      labelSelectorOf({
        kind: 'Deployment',
        spec: {
          selector: {
            matchLabels: { app: 'web', version: 1, canary: false },
            matchExpressions: [
              { key: 'tier', operator: 'In', values: [] },
              { key: 'zone', operator: 'NotIn', values: [] }
            ]
          }
        }
      })
    ).toBe('app=web,version=1,canary=false');
  });

  it('produces only what main accepts', () => {
    const text = labelSelectorOf({
      kind: 'Deployment',
      spec: { selector: { matchLabels: { 'app.kubernetes.io/name': 'web' } } }
    })!;
    expect(LABEL_SELECTOR_PATTERN.test(text)).toBe(true);
    expect(LABEL_SELECTOR_PATTERN.test('a=b; rm -rf /')).toBe(false);
    expect(LABEL_SELECTOR_PATTERN.test('')).toBe(false);
  });
});
