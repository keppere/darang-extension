import { describe, it, expect } from 'vitest';
import {
  describePath,
  mergePlan,
  strategicPlan,
  supportsStrategicPatch,
  valueAt,
  type Obj,
  type PatchPlan
} from './patch';

const deployment = (containers: Obj[], extra: Obj = {}): Obj => ({
  metadata: { name: 'web', labels: { app: 'web' }, ...extra },
  spec: { replicas: 2, template: { spec: { containers } } }
});

const web = { name: 'web', image: 'nginx:1', env: [{ name: 'A', value: '1' }] };
const sidecar = { name: 'proxy', image: 'envoy:1' };

const plan = (a: Obj, b: Obj): PatchPlan => {
  const out = strategicPlan(a, b);
  if (!out || out === 'nothing') throw new Error('expected a plan');
  return out;
};

describe('strategicPlan', () => {
  it('patches only the container that changed, by its name', () => {
    const p = plan(deployment([web, sidecar]), deployment([{ ...web, image: 'nginx:2' }, sidecar]));
    expect(p.contentType).toBe('application/strategic-merge-patch+json');
    expect(p.patch).toEqual({
      spec: { template: { spec: { containers: [{ name: 'web', image: 'nginx:2' }] } } }
    });
    expect(p.paths.map(describePath)).toEqual(['spec.template.spec.containers[name=web].image']);
  });

  it('adds a container whole and deletes one by its key', () => {
    const p = plan(deployment([web, sidecar]), deployment([web, { name: 'log', image: 'x' }]));
    expect(p.patch).toEqual({
      spec: {
        template: {
          spec: {
            containers: [
              { name: 'log', image: 'x' },
              { name: 'proxy', $patch: 'delete' }
            ]
          }
        }
      }
    });
  });

  it('patches env items by name, below the container', () => {
    const p = plan(
      deployment([web]),
      deployment([
        {
          ...web,
          env: [
            { name: 'A', value: '2' },
            { name: 'B', value: 'x' }
          ]
        }
      ])
    );
    expect(p.patch).toEqual({
      spec: {
        template: {
          spec: {
            containers: [
              {
                name: 'web',
                env: [
                  { name: 'A', value: '2' },
                  { name: 'B', value: 'x' }
                ]
              }
            ]
          }
        }
      }
    });
    expect(p.paths.map(describePath)).toEqual([
      'spec.template.spec.containers[name=web].env[name=A].value',
      'spec.template.spec.containers[name=web].env[name=B]'
    ]);
  });

  it('keys a container port by containerPort and a Service port by port', () => {
    const c = (port: number, name: string): Obj => ({
      name: 'web',
      ports: [{ containerPort: port, name }]
    });
    const p = plan(deployment([c(80, 'http')]), deployment([c(80, 'web')]));
    expect(p.paths.map(describePath)).toEqual([
      'spec.template.spec.containers[name=web].ports[containerPort=80].name'
    ]);
    const service = (name: string): Obj => ({ spec: { ports: [{ port: 80, name }] } });
    expect(plan(service('a'), service('b')).paths.map(describePath)).toEqual([
      'spec.ports[port=80].name'
    ]);
  });

  it('replaces a list the server does not merge', () => {
    const rules = (verbs: string[]): Obj => ({ rules: [{ verbs }] });
    const p = plan(rules(['get']), rules(['get', 'list']));
    expect(p.patch).toEqual({ rules: [{ verbs: ['get', 'list'] }] });
  });

  it('ignores a reordered list and says nothing changed', () => {
    expect(strategicPlan(deployment([web, sidecar]), deployment([sidecar, web]))).toBe('nothing');
  });

  it('deletes a removed field with null', () => {
    const p = plan(deployment([web]), { ...deployment([web]), metadata: { name: 'web' } });
    expect(p.patch).toEqual({ metadata: { labels: null } });
  });

  it('falls back when it cannot place a list item or the list is a set', () => {
    // No key on one item: not diffable item by item, so the whole list is replaced (still a valid strategic patch).
    const keyless = plan(deployment([{ image: 'a' } as Obj]), deployment([{ image: 'b' } as Obj]));
    expect(keyless.patch).toEqual({
      spec: { template: { spec: { containers: [{ image: 'b' }] } } }
    });
    // A finalizer list is merged as a set by the server: removing one needs a merge patch.
    expect(
      strategicPlan(
        deployment([web], { finalizers: ['a', 'b'] }),
        deployment([web], { finalizers: ['a'] })
      )
    ).toBeUndefined();
    expect(
      strategicPlan(
        deployment([web], { ownerReferences: [{ uid: '1' }] }),
        deployment([web], { ownerReferences: [] })
      )
    ).toBeUndefined();
  });

  it('falls back to a merge patch when finalizers or owners are removed altogether', () => {
    expect(
      strategicPlan(deployment([web], { finalizers: ['a'] }), deployment([web]))
    ).toBeUndefined();
    expect(
      strategicPlan(deployment([web], { ownerReferences: [{ uid: '1' }] }), deployment([web]))
    ).toBeUndefined();
  });

  it('treats duplicate keys as a plain replacement', () => {
    const dupes = [
      { name: 'x', image: 'a' },
      { name: 'x', image: 'b' }
    ];
    const p = plan(deployment(dupes), deployment([{ name: 'x', image: 'c' }]));
    expect(p.patch).toEqual({
      spec: { template: { spec: { containers: [{ name: 'x', image: 'c' }] } } }
    });
  });
});

describe('valueAt', () => {
  it('follows a list item by its key', () => {
    const doc = deployment([web, sidecar]);
    expect(
      valueAt(doc, [
        'spec',
        'template',
        'spec',
        'containers',
        { key: 'name', value: 'proxy' },
        'image'
      ])
    ).toBe('envoy:1');
    expect(
      valueAt(doc, ['spec', 'template', 'spec', 'containers', { key: 'name', value: 'no' }])
    ).toBe(undefined);
  });
});

describe('mergePlan', () => {
  it('is the plain JSON merge patch', () => {
    const p = mergePlan(deployment([web]), deployment([{ ...web, image: 'nginx:2' }]));
    expect(p).not.toBe('nothing');
    expect((p as PatchPlan).contentType).toBe('application/merge-patch+json');
    // The list is replaced whole.
    expect((p as PatchPlan).patch).toEqual({
      spec: {
        template: { spec: { containers: [{ ...web, image: 'nginx:2' }] } }
      }
    });
  });
});

describe('supportsStrategicPatch', () => {
  it('is for the built-in groups only', () => {
    expect(supportsStrategicPatch('')).toBe(true);
    expect(supportsStrategicPatch('apps')).toBe(true);
    expect(supportsStrategicPatch('cert-manager.io')).toBe(false);
    expect(supportsStrategicPatch('metrics.k8s.io')).toBe(false);
  });
});
