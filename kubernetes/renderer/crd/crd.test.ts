import { describe, it, expect } from 'vitest';
import { parse } from 'yaml';
import { fromControl, readField, toControl, writeField } from './form';
import { CR_EDITORS, crEditorFor } from './registry';

const certificate = `# issued for the shop
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: shop-tls
spec:
  secretName: shop-tls   # the Secret
  dnsNames:
    - shop.example.com
  issuerRef:
    name: letsencrypt
    kind: ClusterIssuer
`;

describe('readField and toControl', () => {
  it('reads values, lists and what is missing', () => {
    expect(readField(certificate, ['spec', 'secretName'])).toBe('shop-tls');
    expect(readField(certificate, ['spec', 'dnsNames'])).toEqual(['shop.example.com']);
    expect(readField(certificate, ['spec', 'duration'])).toBeUndefined();
    expect(readField('a: [', ['a'])).toBeUndefined();
    expect(toControl(['a', 'b'], 'list')).toBe('a, b');
    expect(toControl(undefined, 'text')).toBe('');
    expect(toControl(true, 'boolean')).toBe(true);
    expect(toControl(5, 'number')).toBe('5');
  });
});

describe('fromControl', () => {
  it('turns what is typed into the value, and nothing into a removal', () => {
    expect(fromControl('a, b ,, c', 'list')).toEqual(['a', 'b', 'c']);
    expect(fromControl('  ', 'list')).toBeUndefined();
    expect(fromControl('', 'text')).toBeUndefined();
    expect(fromControl('x', 'text')).toBe('x');
    expect(fromControl('12', 'number')).toBe(12);
    expect(fromControl('twelve', 'number')).toBeUndefined();
    expect(fromControl(true, 'boolean')).toBe(true);
    // Off is false, not a removal: a controller may read an explicit false differently from a missing field.
    expect(fromControl(false, 'boolean')).toBe(false);
  });
});

describe('writeField', () => {
  it('changes one field and leaves the comments and the rest alone', () => {
    const out = writeField(certificate, ['spec', 'secretName'], 'renamed');
    expect(out).toContain('# issued for the shop');
    expect(out).toMatch(/secretName: renamed\s+# the Secret/);
    expect(parse(out).spec.dnsNames).toEqual(['shop.example.com']);
  });

  it('adds a field and its parents when they are not there', () => {
    const out = writeField(
      'kind: Application\nmetadata:\n  name: x\n',
      ['spec', 'source', 'repoURL'],
      'https://g/x'
    );
    expect(parse(out).spec).toEqual({ source: { repoURL: 'https://g/x' } });
  });

  it('sets a list and a boolean', () => {
    const out = writeField(
      writeField(certificate, ['spec', 'dnsNames'], ['a', 'b']),
      ['spec', 'suspend'],
      true
    );
    expect(parse(out).spec.dnsNames).toEqual(['a', 'b']);
    expect(parse(out).spec.suspend).toBe(true);
  });

  it('writes false where the field is set, and adds nothing for a flag that was never set', () => {
    const on = 'kind: Kustomization\nspec:\n  suspend: true\n  prune: true\n';
    expect(parse(writeField(on, ['spec', 'suspend'], false)).spec).toEqual({
      suspend: false,
      prune: true
    });
    expect(writeField('spec:\n  prune: true\n', ['spec', 'suspend'], false)).toBe(
      'spec:\n  prune: true\n'
    );
  });

  it('removes a field, and the objects it leaves empty, but never spec itself', () => {
    const out = writeField(certificate, ['spec', 'issuerRef', 'name'], undefined);
    expect(parse(out).spec.issuerRef).toEqual({ kind: 'ClusterIssuer' });
    const both = writeField(out, ['spec', 'issuerRef', 'kind'], undefined);
    expect(parse(both).spec.issuerRef).toBeUndefined();
    const bare = writeField('spec:\n  a: 1\n', ['spec', 'a'], undefined);
    expect(parse(bare)).toEqual({ spec: {} });
  });

  it('returns text that is not YAML as it was', () => {
    expect(writeField('a: [', ['a'], 'x')).toBe('a: [');
  });
});

describe('the registry', () => {
  it('finds a form by group and kind', () => {
    expect(crEditorFor({ group: 'cert-manager.io', kind: 'Certificate' })?.title).toBe(
      'Certificate'
    );
    expect(crEditorFor({ group: 'cert-manager.io', kind: 'Nothing' })).toBeUndefined();
    expect(crEditorFor({ group: '', kind: 'Pod' })).toBeUndefined();
  });

  it('has fields under spec, and actions that only touch what a quick patch may', () => {
    const now = new Date('2026-10-31T01:02:03Z');
    for (const editor of CR_EDITORS) {
      for (const field of editor.fields) expect(field.path[0]).toBe('spec');
      for (const action of editor.actions) {
        const patch = action.patch({}, now);
        for (const key of Object.keys(patch)) expect(['metadata', 'spec']).toContain(key);
        const metadata = patch.metadata as Record<string, unknown> | undefined;
        if (metadata)
          for (const key of Object.keys(metadata)) expect(['annotations', 'labels']).toContain(key);
      }
    }
  });

  it('offers Suspend or Resume, by the state of the object', () => {
    const flux = crEditorFor({ group: 'kustomize.toolkit.fluxcd.io', kind: 'Kustomization' })!;
    const names = (o: Record<string, unknown>) =>
      flux.actions.filter(a => a.when?.(o) ?? true).map(a => a.id);
    expect(names({ spec: {} })).toEqual(['reconcile', 'suspend']);
    expect(names({ spec: { suspend: true } })).toEqual(['reconcile', 'resume']);
    expect(flux.actions[0].patch({}, new Date('2026-10-31T01:02:03Z'))).toEqual({
      metadata: { annotations: { 'reconcile.fluxcd.io/requestedAt': '2026-10-31T01:02:03.000Z' } }
    });
  });
});
