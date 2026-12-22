import { describe, expect, it } from 'vitest';
import { pathKey, readAt } from './paths';

describe('paths', () => {
  describe('pathKey', () => {
    it('formats simple dotted property paths', () => {
      expect(pathKey(['spec', 'replicas'])).toBe('spec.replicas');
      expect(pathKey(['metadata', 'labels'])).toBe('metadata.labels');
      expect(pathKey(['single'])).toBe('single');
      expect(pathKey([])).toBe('');
    });

    it('formats named list item steps with [key=val]', () => {
      expect(
        pathKey(['spec', 'template', 'spec', 'containers', { key: 'name', value: 'app' }, 'image'])
      ).toBe('spec.template.spec.containers[name=app].image');
    });

    it('formats numeric index steps as [0]', () => {
      expect(pathKey(['spec', 'ports', 0, 'port'])).toBe('spec.ports[0].port');
      expect(pathKey([0])).toBe('[0]');
      expect(pathKey([0, 'name'])).toBe('[0].name');
    });

    it('formats root key-value object steps', () => {
      expect(pathKey([{ key: 'name', value: 'item' }])).toBe('[name=item]');
    });
  });

  describe('readAt', () => {
    const deployment = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'web'
      },
      spec: {
        replicas: 3,
        template: {
          spec: {
            containers: [
              { name: 'app', image: 'nginx:1.20', ports: [{ containerPort: 80 }] },
              { name: 'metrics', image: 'prom/prom:v1', ports: [{ containerPort: 9090 }] }
            ]
          }
        }
      }
    };

    it('reads top-level and nested properties', () => {
      expect(readAt(deployment, ['kind'])).toBe('Deployment');
      expect(readAt(deployment, ['spec', 'replicas'])).toBe(3);
    });

    it('reads container by {key, value} match', () => {
      expect(
        readAt(deployment, [
          'spec',
          'template',
          'spec',
          'containers',
          { key: 'name', value: 'app' },
          'image'
        ])
      ).toBe('nginx:1.20');
      expect(
        readAt(deployment, [
          'spec',
          'template',
          'spec',
          'containers',
          { key: 'name', value: 'metrics' },
          'image'
        ])
      ).toBe('prom/prom:v1');
    });

    it('returns undefined when container with {key, value} is missing', () => {
      expect(
        readAt(deployment, [
          'spec',
          'template',
          'spec',
          'containers',
          { key: 'name', value: 'missing-container' },
          'image'
        ])
      ).toBeUndefined();
    });

    it('reads list item by numeric index', () => {
      expect(
        readAt(deployment, [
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

    it('returns undefined for out-of-bounds or non-existent steps', () => {
      expect(
        readAt(deployment, ['spec', 'template', 'spec', 'containers', 99, 'image'])
      ).toBeUndefined();
      expect(readAt(deployment, ['spec', 'nonexistent'])).toBeUndefined();
      expect(readAt(null, ['spec'])).toBeUndefined();
      expect(readAt(undefined, ['spec'])).toBeUndefined();
    });
  });
});
