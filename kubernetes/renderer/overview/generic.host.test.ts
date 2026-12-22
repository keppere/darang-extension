import { describe, expect, it } from 'vitest';
import type { KubeObject } from '../columns/types';
import { valueAtPath } from './editHelpers';
import { editableLeaves, flattenObject, genericOverview } from './generic';
import type { OverviewContext } from './types';

describe('genericOverview', () => {
  const now = new Date('2026-11-01T12:00:00Z').getTime();
  const ctx: OverviewContext = { now, zone: 'UTC' };

  it('summarizes a custom resource with properties, spec, conditions, and status', () => {
    const cr: KubeObject = {
      apiVersion: 'cert-manager.io/v1',
      kind: 'Certificate',
      metadata: {
        name: 'my-cert',
        namespace: 'cert-system',
        creationTimestamp: '2026-10-31T12:00:00Z',
        generation: 3,
        resourceVersion: '123456',
        uid: 'abcd-1234-efgh'
      },
      spec: {
        secretName: 'my-cert-tls',
        dnsNames: ['example.com', 'api.example.com'],
        issuerRef: {
          name: 'letsencrypt-prod',
          kind: 'ClusterIssuer',
          group: 'cert-manager.io'
        },
        duration: '2160h'
      },
      status: {
        notAfter: '2027-01-29T12:00:00Z',
        renewalTime: '2026-12-30T12:00:00Z',
        conditions: [
          {
            type: 'Ready',
            status: 'True',
            reason: 'Ready',
            message: 'Certificate is up to date and has not expired',
            lastTransitionTime: '2026-10-31T12:05:00Z'
          }
        ]
      }
    };

    const sections = genericOverview(cr, ctx);
    expect(sections).toHaveLength(4);

    // No section may have both non-empty rows and a table
    for (const sec of sections) {
      if (sec.table) {
        expect(sec.rows).toHaveLength(0);
      } else {
        expect(sec.rows.length).toBeGreaterThan(0);
      }
    }

    // 1. Properties
    expect(sections[0].title).toBeUndefined();
    expect(sections[0].rows).toEqual([
      { label: 'Kind', value: 'Certificate' },
      { label: 'API Version', value: 'cert-manager.io/v1', mono: true },
      { label: 'Name', value: 'my-cert', mono: true },
      {
        label: 'Namespace',
        value: 'cert-system',
        link: { kind: 'Namespace', name: 'cert-system' }
      },
      {
        label: 'Created',
        value: '1d ago (2026-10-31 12:00:00)',
        title: '2026-10-31T12:00:00Z · shown in UTC (UTC+00:00)'
      },
      { label: 'Generation', value: '3' },
      { label: 'Resource Version', value: '123456', mono: true },
      { label: 'UID', value: 'abcd-1234-efgh', mono: true }
    ]);

    // 2. Spec
    expect(sections[1].title).toBe('Spec');
    expect(sections[1].rows).toEqual([]);
    expect(sections[1].table?.headers).toEqual(['Key', 'Value']);
    expect(sections[1].table?.kinds).toEqual(['text', 'text']);
    expect(sections[1].table?.lines).toEqual([
      ['secretName', 'my-cert-tls'],
      ['dnsNames', 'example.com, api.example.com'],
      ['issuerRef.name', 'letsencrypt-prod'],
      ['issuerRef.kind', 'ClusterIssuer'],
      ['issuerRef.group', 'cert-manager.io'],
      ['duration', '2160h']
    ]);

    // Cell edits on the Value column (index 1)
    expect(sections[1].table?.cellEdits).toEqual([
      [undefined, { path: ['spec', 'secretName'], control: { type: 'string' } }],
      [undefined, { path: ['spec', 'dnsNames'], control: { type: 'stringList' } }],
      [undefined, { path: ['spec', 'issuerRef', 'name'], control: { type: 'string' } }],
      [undefined, { path: ['spec', 'issuerRef', 'kind'], control: { type: 'string' } }],
      [undefined, { path: ['spec', 'issuerRef', 'group'], control: { type: 'string' } }],
      [undefined, { path: ['spec', 'duration'], control: { type: 'string' } }]
    ]);

    // Each editable leaf's edit.path resolves with valueAtPath to the leaf value
    for (let i = 0; i < sections[1].table!.lines.length; i++) {
      const edit = sections[1].table!.cellEdits![i][1]!;
      const expected =
        sections[1].table!.lines[i][0] === 'dnsNames'
          ? ['example.com', 'api.example.com']
          : sections[1].table!.lines[i][1];
      expect(valueAtPath(cr, edit.path)).toEqual(expected);
    }

    // 3. Conditions
    expect(sections[2].title).toBe('Conditions');
    expect(sections[2].rows).toEqual([]);
    expect(sections[2].table?.headers).toEqual([
      'Type',
      'Status',
      'Reason',
      'Message',
      'Last Transition'
    ]);
    expect(sections[2].table?.kinds).toEqual(['text', 'status', 'text', 'text', 'text']);
    expect(sections[2].table?.lines).toEqual([
      [
        'Ready',
        'True',
        'Ready',
        'Certificate is up to date and has not expired',
        '2026-10-31 12:05:00'
      ]
    ]);

    // 4. Status (excluding conditions)
    expect(sections[3].title).toBe('Status');
    expect(sections[3].rows).toEqual([]);
    expect(sections[3].table?.headers).toEqual(['Key', 'Value']);
    expect(sections[3].table?.lines).toEqual([
      ['notAfter', '2027-01-29T12:00:00Z'],
      ['renewalTime', '2026-12-30T12:00:00Z']
    ]);
    // Status section has no cellEdits at all
    expect(sections[3].table?.cellEdits).toBeUndefined();
  });

  it('handles a Flux Kustomization-like custom resource with nested objects, lists, numbers, floats, booleans, nulls, and maps', () => {
    const kustomization: KubeObject = {
      apiVersion: 'kustomize.toolkit.fluxcd.io/v1',
      kind: 'Kustomization',
      metadata: {
        name: 'podinfo',
        namespace: 'flux-system'
      },
      spec: {
        // nested objects
        sourceRef: {
          kind: 'GitRepository',
          name: 'podinfo'
        },
        // list of objects
        patches: [
          {
            patch: 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: podinfo',
            target: {
              kind: 'Deployment',
              name: 'podinfo'
            }
          }
        ],
        // list of strings
        dependsOn: ['infra', 'redis'],
        // integer number -> editInt
        retryInterval: 60,
        // float (non-integer number) -> read-only
        ratio: 1.75,
        // booleans -> editBool
        prune: true,
        suspend: false,
        // null -> read-only
        decryption: null,
        // empty map -> read-only
        substitute: {}
      },
      status: {
        observedGeneration: 1,
        conditions: [
          {
            type: 'Ready',
            status: 'True',
            reason: 'ReconciliationSucceeded',
            message: 'Applied revision: main@sha1:abcdef12',
            lastTransitionTime: '2026-10-31T12:00:00Z'
          }
        ]
      }
    };

    const sections = genericOverview(kustomization, ctx);

    // No section may have both non-empty rows and a table
    for (const sec of sections) {
      if (sec.table) {
        expect(sec.rows).toHaveLength(0);
      } else {
        expect(sec.rows.length).toBeGreaterThan(0);
      }
    }

    const specSection = sections.find(s => s.title === 'Spec');
    expect(specSection).toBeDefined();
    expect(specSection!.rows).toEqual([]);
    const table = specSection!.table!;
    expect(table.cellEdits).toBeDefined();

    // Map lines to cellEdit on Value column (index 1)
    const lineEdits = new Map(
      table.lines.map(([key, val], idx) => [key, { val, edit: table.cellEdits?.[idx]?.[1] }])
    );

    // nested objects: string
    expect(lineEdits.get('sourceRef.kind')?.edit).toEqual({
      path: ['spec', 'sourceRef', 'kind'],
      control: { type: 'string' }
    });
    expect(lineEdits.get('sourceRef.name')?.edit).toEqual({
      path: ['spec', 'sourceRef', 'name'],
      control: { type: 'string' }
    });

    // list of objects: multiline string patch
    expect(lineEdits.get('patches.0.patch')?.edit).toEqual({
      path: ['spec', 'patches', 0, 'patch'],
      control: { type: 'string', multiline: true }
    });
    expect(lineEdits.get('patches.0.target.kind')?.edit).toEqual({
      path: ['spec', 'patches', 0, 'target', 'kind'],
      control: { type: 'string' }
    });
    expect(lineEdits.get('patches.0.target.name')?.edit).toEqual({
      path: ['spec', 'patches', 0, 'target', 'name'],
      control: { type: 'string' }
    });

    // list of strings: stringList
    expect(lineEdits.get('dependsOn')?.edit).toEqual({
      path: ['spec', 'dependsOn'],
      control: { type: 'stringList' }
    });

    // integer number: int
    expect(lineEdits.get('retryInterval')?.edit).toEqual({
      path: ['spec', 'retryInterval'],
      control: { type: 'int' }
    });

    // float number: read-only (no edit)
    expect(lineEdits.get('ratio')?.val).toBe('1.75');
    expect(lineEdits.get('ratio')?.edit).toBeUndefined();

    // booleans: bool
    expect(lineEdits.get('prune')?.edit).toEqual({
      path: ['spec', 'prune'],
      control: { type: 'bool' }
    });
    expect(lineEdits.get('suspend')?.edit).toEqual({
      path: ['spec', 'suspend'],
      control: { type: 'bool' }
    });

    // null: read-only (value: '—', no edit)
    expect(lineEdits.get('decryption')?.val).toBe('—');
    expect(lineEdits.get('decryption')?.edit).toBeUndefined();

    // empty map: read-only (value: '{}', no edit)
    expect(lineEdits.get('substitute')?.val).toBe('{}');
    expect(lineEdits.get('substitute')?.edit).toBeUndefined();

    // Each editable leaf's edit.path resolves with valueAtPath to the leaf value
    for (let i = 0; i < table.lines.length; i++) {
      const edit = table.cellEdits![i]?.[1];
      if (edit) {
        const raw = valueAtPath(kustomization, edit.path);
        if (Array.isArray(raw)) {
          expect(raw).toEqual(['infra', 'redis']);
        } else {
          expect(raw).toEqual(
            edit.control.type === 'int'
              ? Number(table.lines[i][1])
              : edit.control.type === 'bool'
                ? table.lines[i][1] === 'true'
                : table.lines[i][1]
          );
        }
      }
    }

    // Status section has no cellEdits at all
    const statusSection = sections.find(s => s.title === 'Status');
    expect(statusSection).toBeDefined();
    expect(statusSection!.rows).toEqual([]);
    expect(statusSection!.table?.cellEdits).toBeUndefined();

    // editableLeaves yields all editable leaves under spec
    const leaves = editableLeaves(kustomization);
    expect(leaves.length).toBeGreaterThan(0);
    for (const leaf of leaves) {
      expect(valueAtPath(kustomization, leaf.path)).toEqual(leaf.value);
    }
  });

  it('extracts editableLeaves matching valueAtPath', () => {
    const cr: KubeObject = {
      apiVersion: 'cert-manager.io/v1',
      kind: 'Certificate',
      metadata: { name: 'my-cert' },
      spec: {
        secretName: 'my-cert-tls',
        dnsNames: ['example.com', 'api.example.com'],
        issuerRef: { name: 'letsencrypt-prod' }
      }
    };

    const leaves = editableLeaves(cr);
    expect(leaves).toEqual([
      { path: ['spec', 'secretName'], value: 'my-cert-tls' },
      { path: ['spec', 'dnsNames'], value: ['example.com', 'api.example.com'] },
      { path: ['spec', 'issuerRef', 'name'], value: 'letsencrypt-prod' }
    ]);

    for (const leaf of leaves) {
      expect(valueAtPath(cr, leaf.path)).toEqual(leaf.value);
    }
  });

  it('handles top-level data for ConfigMap-like kinds and attaches edits under data', () => {
    const cmLike: KubeObject = {
      apiVersion: 'example.com/v1',
      kind: 'ConfigTemplate',
      metadata: { name: 'app-config' },
      data: {
        'config.yaml': 'server:\n  port: 8080\n',
        env: 'production',
        replicas: 3
      }
    };

    const sections = genericOverview(cmLike, ctx);
    const dataSection = sections.find(s => s.title === 'Data');
    expect(dataSection).toBeDefined();
    expect(dataSection?.rows).toEqual([]);
    const table = dataSection!.table!;
    expect(table.lines).toHaveLength(3);

    const lineEdits = new Map(
      table.lines.map(([key, val], idx) => [key, { val, edit: table.cellEdits?.[idx]?.[1] }])
    );

    expect(lineEdits.get('config.yaml')?.edit).toEqual({
      path: ['data', 'config.yaml'],
      control: { type: 'string', multiline: true }
    });
    expect(lineEdits.get('env')?.edit).toEqual({
      path: ['data', 'env'],
      control: { type: 'string' }
    });
    expect(lineEdits.get('replicas')?.edit).toEqual({
      path: ['data', 'replicas'],
      control: { type: 'int' }
    });

    for (let i = 0; i < table.lines.length; i++) {
      const edit = table.cellEdits![i][1]!;
      expect(valueAtPath(cmLike, edit.path)).toEqual(
        table.lines[i][0] === 'replicas' ? 3 : table.lines[i][1]
      );
    }

    const leaves = editableLeaves(cmLike);
    expect(leaves).toHaveLength(3);
    for (const leaf of leaves) {
      expect(valueAtPath(cmLike, leaf.path)).toEqual(leaf.value);
    }
  });

  it('does not add Data section when object has no data', () => {
    const objWithoutData: KubeObject = {
      apiVersion: 'example.com/v1',
      kind: 'CustomResource',
      metadata: { name: 'no-data' },
      spec: { field: 'val' }
    };

    const sections = genericOverview(objWithoutData, ctx);
    expect(sections.some(s => s.title === 'Data')).toBe(false);
  });

  it('leaves lines uneditable when under a key named status or metadata', () => {
    const crWithStatus: KubeObject = {
      apiVersion: 'example.com/v1',
      kind: 'CustomController',
      metadata: { name: 'test' },
      spec: {
        status: 'active',
        nested: {
          status: 'ready',
          value: 'allowed'
        }
      }
    };

    const sections = genericOverview(crWithStatus, ctx);
    const specSection = sections.find(s => s.title === 'Spec');
    const table = specSection!.table!;
    const lineEdits = new Map(table.lines.map(([key], idx) => [key, table.cellEdits?.[idx]?.[1]]));

    expect(lineEdits.get('status')).toBeUndefined();
    expect(lineEdits.get('nested.status')).toBeUndefined();
    expect(lineEdits.get('nested.value')).toEqual({
      path: ['spec', 'nested', 'value'],
      control: { type: 'string' }
    });
  });

  it('ensures Secrets have no edits anywhere', () => {
    const secret: KubeObject = {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: {
        name: 'database-secret',
        namespace: 'default'
      },
      data: {
        password: 'c2VjcmV0LXBhc3N3b3Jk',
        token: 'dG9rZW4='
      }
    };

    const sections = genericOverview(secret, ctx);
    for (const section of sections) {
      if (section.table) {
        expect(section.table.cellEdits).toBeUndefined();
      }
      for (const row of section.rows) {
        expect(row.edit).toBeUndefined();
      }
    }

    expect(editableLeaves(secret)).toEqual([]);
  });

  it('caps at 300 rows and marks the "… N more" line with no edit', () => {
    const bigObj: Record<string, number> = {};
    for (let i = 0; i < 350; i++) {
      bigObj[`field_${i}`] = i;
    }
    const cr: KubeObject = {
      apiVersion: 'example.com/v1',
      kind: 'BigResource',
      metadata: { name: 'big' },
      spec: bigObj
    };

    const sections = genericOverview(cr, ctx);
    const specSection = sections.find(s => s.title === 'Spec');
    const table = specSection!.table!;
    expect(table.lines).toHaveLength(301);
    expect(table.lines[299][0]).toBe('field_299');
    expect(table.cellEdits?.[299]?.[1]?.path).toEqual(['spec', 'field_299']);
    expect(table.lines[300]).toEqual(['…', '… 50 more']);
    expect(table.cellEdits?.[300]?.[1]).toBeUndefined();

    // editableLeaves also capped at 300
    const leaves = editableLeaves(cr);
    expect(leaves).toHaveLength(300);
    expect(leaves[299]).toEqual({ path: ['spec', 'field_299'], value: 299 });
  });

  describe('flattenObject', () => {
    it('flattens nested objects with dotted paths and array of objects with numbered paths', () => {
      const data = {
        app: {
          config: {
            port: 8080,
            enabled: true
          }
        },
        containers: [
          { name: 'web', image: 'nginx:1.27' },
          { name: 'sidecar', image: 'busybox' }
        ]
      };

      const lines = flattenObject(data);
      expect(lines).toEqual([
        ['app.config.port', '8080'],
        ['app.config.enabled', 'true'],
        ['containers.0.name', 'web'],
        ['containers.0.image', 'nginx:1.27'],
        ['containers.1.name', 'sidecar'],
        ['containers.1.image', 'busybox']
      ]);
    });

    it('joins array of scalars with commas', () => {
      const data = {
        tags: ['prod', 'web', 'frontend'],
        ports: [80, 443]
      };

      const lines = flattenObject(data);
      expect(lines).toEqual([
        ['tags', 'prod, web, frontend'],
        ['ports', '80, 443']
      ]);
    });

    it('truncates values longer than 200 characters with ellipsis', () => {
      const longVal = 'a'.repeat(250);
      const lines = flattenObject({ longField: longVal });
      expect(lines[0][0]).toBe('longField');
      expect(lines[0][1]).toHaveLength(201); // 200 + '…'
      expect(lines[0][1].endsWith('…')).toBe(true);
    });

    it('caps output at maxLines and adds ellipsis more line', () => {
      const bigObj: Record<string, number> = {};
      for (let i = 0; i < 350; i++) {
        bigObj[`field_${i}`] = i;
      }

      const lines = flattenObject(bigObj, 300);
      expect(lines).toHaveLength(301);
      expect(lines[299][0]).toBe('field_299');
      expect(lines[300]).toEqual(['…', '… 50 more']);
    });

    it('handles circular references and deep structures safely without throwing', () => {
      const cyclic: Record<string, unknown> = { a: 1 };
      cyclic.self = cyclic;

      expect(() => flattenObject(cyclic)).not.toThrow();
      const lines = flattenObject(cyclic);
      expect(lines).toContainEqual(['self', '[Circular]']);
    });
  });
});
