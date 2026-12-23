import { describe, expect, it } from 'vitest';
import { byKey, editInt, editLocked, unsetRow, valueAtPath } from './editHelpers';

const deployment = {
  spec: {
    replicas: 3,
    template: {
      spec: {
        containers: [
          { name: 'app', image: 'nginx:1', ports: [{ containerPort: 80 }] },
          { name: 'sidecar', image: 'envoy:2' }
        ]
      }
    }
  }
};

describe('valueAtPath', () => {
  it('walks keys, indexes and keyed list items', () => {
    expect(valueAtPath(deployment, ['spec', 'replicas'])).toBe(3);
    expect(
      valueAtPath(deployment, [
        'spec',
        'template',
        'spec',
        'containers',
        byKey('name', 'sidecar'),
        'image'
      ])
    ).toBe('envoy:2');
    expect(
      valueAtPath(deployment, [
        'spec',
        'template',
        'spec',
        'containers',
        0,
        'ports',
        0,
        'containerPort'
      ])
    ).toBe(80);
  });

  it('gives undefined for a missing step instead of throwing', () => {
    expect(valueAtPath(deployment, ['spec', 'nothing', 'deeper'])).toBeUndefined();
    expect(
      valueAtPath(deployment, [
        'spec',
        'template',
        'spec',
        'containers',
        byKey('name', 'gone'),
        'image'
      ])
    ).toBeUndefined();
    expect(valueAtPath(null, ['spec'])).toBeUndefined();
    // An item without the key is not an item whose key is the text "undefined".
    expect(
      valueAtPath(deployment, [
        'spec',
        'template',
        'spec',
        'containers',
        byKey('nope', 'undefined')
      ])
    ).toBeUndefined();
    expect(valueAtPath({ spec: [] }, ['spec', 'x'])).toBeUndefined();
  });
});

describe('descriptor constructors', () => {
  it('build the shapes the contract names', () => {
    expect(editInt(['spec', 'replicas'], { min: 0 })).toEqual({
      path: ['spec', 'replicas'],
      control: { type: 'int', min: 0 }
    });
    expect(editLocked(['spec', 'selector'], { type: 'string' }, 'Immutable').lockedReason).toBe(
      'Immutable'
    );
    const row = unsetRow('Min Ready Seconds', editInt(['spec', 'minReadySeconds']));
    expect(row).toMatchObject({ label: 'Min Ready Seconds', value: '—', edit: { unset: true } });
  });
});
