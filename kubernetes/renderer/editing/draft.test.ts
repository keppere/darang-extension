import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { REMOVE } from './controls';
import {
  applyDraft,
  describeChanges,
  detectConflicts,
  dirtyCount,
  dirtyKeys,
  discard,
  emptyDraft,
  getEntry,
  isDirty,
  revertEntry,
  setEntry
} from './draft';

describe('draft', () => {
  const sampleDeployment = `# Top header comment for the deployment
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web-app # Name comment
  labels:
    app: old-app
    tier: frontend
spec:
  replicas: 1 # Replica count
  template:
    metadata:
      labels:
        app: old-app
    spec:
      nodeSelector:
        disk: ssd
      containers:
        - name: app
          image: "nginx:1.20" # Primary container
          env:
            - name: PORT
              value: "8080"
            - name: TO_REMOVE
              value: "yes"
        - name: sidecar
          image: "busybox:1.35" # Sidecar container
`;

  const sampleLiveObject = {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: {
      name: 'web-app',
      labels: {
        app: 'old-app',
        tier: 'frontend'
      }
    },
    spec: {
      replicas: 1,
      template: {
        metadata: {
          labels: { app: 'old-app' }
        },
        spec: {
          nodeSelector: { disk: 'ssd' },
          containers: [
            {
              name: 'app',
              image: 'nginx:1.20',
              env: [
                { name: 'PORT', value: '8080' },
                { name: 'TO_REMOVE', value: 'yes' }
              ]
            },
            {
              name: 'sidecar',
              image: 'busybox:1.35'
            }
          ]
        }
      }
    }
  };

  describe('setEntry, revertEntry and clean round-trip to base', () => {
    it('records entry and captures base from liveObject only on first edit', () => {
      let draft = emptyDraft();
      expect(isDirty(draft)).toBe(false);
      expect(dirtyCount(draft)).toBe(0);

      // First edit: replicas from 1 to 3
      draft = setEntry(
        draft,
        { path: ['spec', 'replicas'], control: { type: 'int' } },
        3,
        sampleLiveObject
      );
      expect(isDirty(draft)).toBe(true);
      expect(dirtyCount(draft)).toBe(1);
      const entry = getEntry(draft, ['spec', 'replicas']);
      expect(entry).toBeDefined();
      expect(entry?.base).toBe(1);
      expect(entry?.value).toBe(3);

      // Second edit: change replicas to 5; base should still be 1
      draft = setEntry(
        draft,
        { path: ['spec', 'replicas'], control: { type: 'int' } },
        5,
        sampleLiveObject
      );
      expect(dirtyCount(draft)).toBe(1);
      const updated = getEntry(draft, ['spec', 'replicas']);
      expect(updated?.base).toBe(1);
      expect(updated?.value).toBe(5);

      // Setting back to base removes the entry
      draft = setEntry(
        draft,
        { path: ['spec', 'replicas'], control: { type: 'int' } },
        1,
        sampleLiveObject
      );
      expect(isDirty(draft)).toBe(false);
      expect(dirtyCount(draft)).toBe(0);
      expect(getEntry(draft, ['spec', 'replicas'])).toBeUndefined();
    });

    it('removes entry when setting unset property back to REMOVE (equivalent to undefined)', () => {
      let draft = emptyDraft();
      // Unset property: resources.limits.cpu
      const path = [
        'spec',
        'template',
        'spec',
        'containers',
        { key: 'name', value: 'app' },
        'resources',
        'limits',
        'cpu'
      ];
      // Live object has no resources, base is undefined
      draft = setEntry(draft, { path, control: { type: 'quantity' } }, '100m', sampleLiveObject);
      expect(isDirty(draft)).toBe(true);
      expect(getEntry(draft, path)?.base).toBeUndefined();

      // Setting value back to REMOVE should remove the entry because undefined == REMOVE
      draft = setEntry(draft, { path, control: { type: 'quantity' } }, REMOVE, sampleLiveObject);
      expect(isDirty(draft)).toBe(false);
      expect(getEntry(draft, path)).toBeUndefined();
    });

    it('supports revertEntry and discard', () => {
      let draft = emptyDraft();
      draft = setEntry(
        draft,
        { path: ['spec', 'replicas'], control: { type: 'int' } },
        2,
        sampleLiveObject
      );
      draft = setEntry(
        draft,
        {
          path: ['spec', 'template', 'spec', 'containers', { key: 'name', value: 'app' }, 'image'],
          control: { type: 'string' }
        },
        'nginx:1.21',
        sampleLiveObject
      );
      expect(dirtyCount(draft)).toBe(2);
      expect(dirtyKeys(draft)).toHaveLength(2);

      draft = revertEntry(draft, ['spec', 'replicas']);
      expect(dirtyCount(draft)).toBe(1);
      expect(getEntry(draft, ['spec', 'replicas'])).toBeUndefined();

      draft = discard();
      expect(isDirty(draft)).toBe(false);
      expect(dirtyCount(draft)).toBe(0);
    });

    it('throws Error when attempting to edit Secret data or stringData', () => {
      const secretLive = {
        apiVersion: 'v1',
        kind: 'Secret',
        metadata: { name: 'my-secret' },
        data: { token: '***' }
      };

      expect(() =>
        setEntry(
          emptyDraft(),
          { path: ['data', 'token'], control: { type: 'string' } },
          'new-token',
          secretLive,
          'Secret'
        )
      ).toThrow('A Secret is not edited here');

      expect(() =>
        setEntry(
          emptyDraft(),
          { path: ['stringData', 'token'], control: { type: 'string' } },
          'new-token',
          secretLive,
          'Secret'
        )
      ).toThrow('A Secret is not edited here');

      // Non-Secret objects with data (e.g. ConfigMap) are allowed
      expect(() =>
        setEntry(
          emptyDraft(),
          { path: ['data', 'config.json'], control: { type: 'string' } },
          '{}',
          { kind: 'ConfigMap' },
          'ConfigMap'
        )
      ).not.toThrow();
    });
  });

  describe('detectConflicts and describeChanges', () => {
    it('detectConflicts flags changed live value but not when live value matches draft value', () => {
      let draft = emptyDraft();
      draft = setEntry(
        draft,
        { path: ['spec', 'replicas'], control: { type: 'int' } },
        3,
        sampleLiveObject
      );

      // Case 1: live object still has replicas = 1 (equal to base) -> no conflict
      expect(detectConflicts(draft, sampleLiveObject)).toEqual([]);

      // Case 2: cluster changed replicas to 2 (diff from base 1 AND diff from draft 3) -> CONFLICT
      const changedLive = {
        ...sampleLiveObject,
        spec: { ...sampleLiveObject.spec, replicas: 2 }
      };
      expect(detectConflicts(draft, changedLive)).toEqual(['spec.replicas']);

      // Case 3: cluster changed replicas to 3 (matching draft value) -> NO conflict
      const matchingLive = {
        ...sampleLiveObject,
        spec: { ...sampleLiveObject.spec, replicas: 3 }
      };
      expect(detectConflicts(draft, matchingLive)).toEqual([]);
    });

    it('describeChanges summarizes unsaved changes with last path step as label', () => {
      let draft = emptyDraft();
      draft = setEntry(
        draft,
        { path: ['spec', 'replicas'], control: { type: 'int' } },
        4,
        sampleLiveObject
      );
      draft = setEntry(
        draft,
        {
          path: ['spec', 'template', 'spec', 'containers', { key: 'name', value: 'app' }, 'image'],
          control: { type: 'string' }
        },
        'nginx:1.22',
        sampleLiveObject
      );

      const changes = describeChanges(draft, sampleLiveObject);
      expect(changes).toEqual([
        {
          key: 'spec.replicas',
          label: 'replicas',
          before: 1,
          after: 4
        },
        {
          key: 'spec.template.spec.containers[name=app].image',
          label: 'image',
          before: 'nginx:1.20',
          after: 'nginx:1.22'
        }
      ]);
    });
  });

  describe('applyDraft', () => {
    it('applies comprehensive changes to a real Deployment manifest', () => {
      let draft = emptyDraft();

      // 1. Change replicas
      draft = setEntry(
        draft,
        { path: ['spec', 'replicas'], control: { type: 'int' } },
        3,
        sampleLiveObject
      );

      // 2. Change container image by name
      draft = setEntry(
        draft,
        {
          path: ['spec', 'template', 'spec', 'containers', { key: 'name', value: 'app' }, 'image'],
          control: { type: 'string' }
        },
        'nginx:1.21',
        sampleLiveObject
      );

      // 3. Set a resource limit that had no resources
      draft = setEntry(
        draft,
        {
          path: [
            'spec',
            'template',
            'spec',
            'containers',
            { key: 'name', value: 'app' },
            'resources',
            'limits',
            'cpu'
          ],
          control: { type: 'quantity' }
        },
        '250m',
        sampleLiveObject
      );

      // 4. Clear nodeSelector (parents removed)
      draft = setEntry(
        draft,
        {
          path: ['spec', 'template', 'spec', 'nodeSelector'],
          control: { type: 'map' }
        },
        REMOVE,
        sampleLiveObject
      );

      // 5. Replace labels as a map
      draft = setEntry(
        draft,
        { path: ['metadata', 'labels'], control: { type: 'map' } },
        { app: 'new-app', tier: 'api' },
        sampleLiveObject
      );

      // 6. Add and remove an env item through a list entry
      draft = setEntry(
        draft,
        {
          path: ['spec', 'template', 'spec', 'containers', { key: 'name', value: 'app' }, 'env'],
          control: { type: 'list' }
        },
        [
          { name: 'PORT', value: '9000' },
          { name: 'ADDED_ENV', value: 'hello' }
        ],
        sampleLiveObject
      );

      const result = applyDraft(sampleDeployment, draft);
      expect(result.stale).toEqual([]);

      // Verify comments survived
      expect(result.yaml).toContain('# Top header comment for the deployment');
      expect(result.yaml).toContain('# Name comment');
      expect(result.yaml).toContain('# Replica count');
      expect(result.yaml).toContain('# Primary container');
      expect(result.yaml).toContain('# Sidecar container');

      // Parse resulting YAML to verify data structure
      const parsed = parse(result.yaml);
      expect(parsed.spec.replicas).toBe(3);
      expect(parsed.metadata.labels).toEqual({ app: 'new-app', tier: 'api' });

      const appContainer = parsed.spec.template.spec.containers.find(
        (c: { name: string }) => c.name === 'app'
      );
      expect(appContainer.image).toBe('nginx:1.21');
      expect(appContainer.resources.limits.cpu).toBe('250m');
      expect(appContainer.env).toEqual([
        { name: 'PORT', value: '9000' },
        { name: 'ADDED_ENV', value: 'hello' }
      ]);

      // nodeSelector should be completely gone
      expect(parsed.spec.template.spec.nodeSelector).toBeUndefined();
    });

    it('reports unknown container name as stale and skips it', () => {
      let draft = emptyDraft();
      draft = setEntry(
        draft,
        {
          path: [
            'spec',
            'template',
            'spec',
            'containers',
            { key: 'name', value: 'unknown-container' },
            'image'
          ],
          control: { type: 'string' }
        },
        'nginx:alpine',
        sampleLiveObject
      );

      const result = applyDraft(sampleDeployment, draft);
      expect(result.stale).toEqual(['spec.template.spec.containers[name=unknown-container].image']);
      // Deployment YAML remains unchanged
      expect(parse(result.yaml)).toEqual(parse(sampleDeployment));
    });

    it('reports out-of-bounds numeric index as stale', () => {
      let draft = emptyDraft();
      draft = setEntry(
        draft,
        {
          path: ['spec', 'template', 'spec', 'containers', 99, 'image'],
          control: { type: 'string' }
        },
        'nginx:alpine',
        sampleLiveObject
      );

      const result = applyDraft(sampleDeployment, draft);
      expect(result.stale).toEqual(['spec.template.spec.containers[99].image']);
    });

    it('returns invalid YAML unchanged with every key marked stale', () => {
      const invalidYaml = 'apiVersion: apps/v1\nkind: [broken';
      let draft = emptyDraft();
      draft = setEntry(
        draft,
        { path: ['spec', 'replicas'], control: { type: 'int' } },
        3,
        sampleLiveObject
      );
      draft = setEntry(
        draft,
        { path: ['metadata', 'name'], control: { type: 'string' } },
        'new-name',
        sampleLiveObject
      );

      const result = applyDraft(invalidYaml, draft);
      expect(result.yaml).toBe(invalidYaml);
      expect(result.stale).toEqual(['metadata.name', 'spec.replicas']);
    });

    it('two entries in the same list do not shift each other index (resolve by name, not position)', () => {
      let draft = emptyDraft();
      // Entry for 'sidecar'
      draft = setEntry(
        draft,
        {
          path: [
            'spec',
            'template',
            'spec',
            'containers',
            { key: 'name', value: 'sidecar' },
            'image'
          ],
          control: { type: 'string' }
        },
        'busybox:latest',
        sampleLiveObject
      );
      // Entry for 'app'
      draft = setEntry(
        draft,
        {
          path: ['spec', 'template', 'spec', 'containers', { key: 'name', value: 'app' }, 'image'],
          control: { type: 'string' }
        },
        'nginx:1.23',
        sampleLiveObject
      );

      const result = applyDraft(sampleDeployment, draft);
      expect(result.stale).toEqual([]);

      const parsed = parse(result.yaml);
      const app = parsed.spec.template.spec.containers.find(
        (c: { name: string }) => c.name === 'app'
      );
      const sidecar = parsed.spec.template.spec.containers.find(
        (c: { name: string }) => c.name === 'sidecar'
      );
      expect(app.image).toBe('nginx:1.23');
      expect(sidecar.image).toBe('busybox:latest');
    });

    it('never throws on unexpected inputs or malformed paths', () => {
      let draft = emptyDraft();
      draft = setEntry(
        draft,
        {
          // Trying to access child of a scalar
          path: ['apiVersion', 'subField', 'deepField'],
          control: { type: 'string' }
        },
        'val',
        sampleLiveObject
      );

      expect(() => applyDraft(sampleDeployment, draft)).not.toThrow();
      const res = applyDraft(sampleDeployment, draft);
      expect(res.stale).toContain('apiVersion.subField.deepField');
    });

    it('returns empty stale array and unchanged text for empty draft', () => {
      const res = applyDraft(sampleDeployment, emptyDraft());
      expect(res.yaml).toBe(sampleDeployment);
      expect(res.stale).toEqual([]);
    });
  });

  describe('module boundaries', () => {
    it('imports nothing from react, electron or stores', async () => {
      const fs = await import('fs');
      const files = ['controls.ts', 'paths.ts', 'draft.ts', 'index.ts'];
      for (const file of files) {
        const content = fs.readFileSync(new URL(`./${file}`, import.meta.url), 'utf-8');
        expect(content).not.toMatch(/from ['"]react['"]/);
        expect(content).not.toMatch(/from ['"]electron['"]/);
        expect(content).not.toMatch(/from ['"]@electron\//);
        expect(content).not.toMatch(/from ['"].*store.*['"]/);
      }
    });
  });
});

describe('review fixes', () => {
  const deployment = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  labels:
spec:
  replicas: 3
`;
  it('removing the last field of the spec leaves the spec in place', () => {
    const live = { kind: 'Deployment', spec: { replicas: 3 } };
    const draft = setEntry(
      emptyDraft(),
      { path: ['spec', 'replicas'], control: { type: 'int' } },
      REMOVE,
      live
    );
    const { yaml } = applyDraft(deployment, draft);
    expect(yaml).toMatch(/^spec:/m);
    expect(yaml).not.toMatch(/replicas/);
  });

  it('fills a map that the manifest wrote as an empty key', () => {
    const live = { kind: 'Deployment', metadata: { name: 'web', labels: null } };
    const draft = setEntry(
      emptyDraft(),
      { path: ['metadata', 'labels'], control: { type: 'map' } },
      { team: 'shop' },
      live
    );
    const { yaml, stale } = applyDraft(deployment, draft);
    expect(stale).toEqual([]);
    expect(yaml).toMatch(/labels:\n\s+team: shop/);
    // A deeper edit through that empty key works as well.
    const deeper = setEntry(
      emptyDraft(),
      { path: ['metadata', 'labels', 'team'], control: { type: 'string' } },
      'shop',
      live
    );
    const result = applyDraft(deployment, deeper);
    expect(result.stale).toEqual([]);
    expect(result.yaml).toMatch(/team: shop/);
  });

  it('refuses a Secret by the kind of the object even when the caller names none', () => {
    const secret = { kind: 'Secret', data: { k: 'x' } };
    expect(() =>
      setEntry(emptyDraft(), { path: ['data', 'k'], control: { type: 'string' } }, 'y', secret)
    ).toThrow('A Secret is not edited here');
  });
});
