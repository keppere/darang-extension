import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { REMOVE } from './controls';
import { applyDraft, getEntry, setEntry, emptyDraft } from './draft';
import { draftFromYaml, keepBases, textMeansDraft } from './fromYaml';

const live = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  labels:
    app: web
    tier: front
spec:
  replicas: 2
  template:
    spec:
      containers:
        - name: app
          image: nginx:1.20
        - name: side
          image: busybox
`;

const draftOf = (text: string) => {
  const result = draftFromYaml(live, text);
  if (!result.ok) throw new Error(result.message);
  return result.draft;
};

describe('draftFromYaml', () => {
  it('has no edits for the same text, whatever its comments and spacing', () => {
    expect(draftOf(live).entries.size).toBe(0);
    expect(
      draftOf(`# a comment\n${live.replace('replicas: 2', 'replicas:   2 # two')}`).entries.size
    ).toBe(0);
  });

  it('reads a changed scalar as one edit at its path', () => {
    const draft = draftOf(live.replace('replicas: 2', 'replicas: 5'));
    expect([...draft.entries.keys()]).toEqual(['spec.replicas']);
    expect(getEntry(draft, ['spec', 'replicas'])).toMatchObject({ value: 5, base: 2 });
  });

  it('reads an added key and a removed key', () => {
    const draft = draftOf(live.replace('    tier: front\n', '    team: core\n'));
    expect(getEntry(draft, ['metadata', 'labels', 'tier'])?.value).toBe(REMOVE);
    expect(getEntry(draft, ['metadata', 'labels', 'team'])?.value).toBe('core');
    expect(draft.entries.size).toBe(2);
  });

  it('writes a list whole when one of its items changes', () => {
    const draft = draftOf(live.replace('nginx:1.20', 'nginx:1.27'));
    const key = [...draft.entries.keys()];
    expect(key).toEqual(['spec.template.spec.containers']);
    expect(getEntry(draft, ['spec', 'template', 'spec', 'containers'])?.value).toEqual([
      { name: 'app', image: 'nginx:1.27' },
      { name: 'side', image: 'busybox' }
    ]);
  });

  it('writes a new section whole', () => {
    const draft = draftOf(
      live.replace('  replicas: 2\n', '  replicas: 2\n  strategy:\n    type: Recreate\n')
    );
    expect([...draft.entries.keys()]).toEqual(['spec.strategy']);
    expect(getEntry(draft, ['spec', 'strategy'])?.value).toEqual({ type: 'Recreate' });
  });

  it('round-trips through applyDraft', () => {
    const typed = live
      .replace('replicas: 2', 'replicas: 3')
      .replace('    tier: front\n', '    team: core\n')
      .replace('busybox', 'busybox:1.36');
    const applied = applyDraft(live, draftOf(typed));
    expect(applied.stale).toEqual([]);
    expect(parse(applied.yaml)).toEqual(parse(typed));
  });

  it('means the draft an Overview edit makes, whatever the shape of its entries', () => {
    const fromUi = setEntry(
      emptyDraft(),
      { path: ['spec', 'replicas'], control: { type: 'int' } },
      7,
      parse(live)
    );
    expect(textMeansDraft(live, live.replace('replicas: 2', 'replicas: 7'), fromUi)).toBe(true);
    expect(textMeansDraft(live, live.replace('replicas: 2', 'replicas: 8'), fromUi)).toBe(false);
    // The Overview writes a whole map where the YAML's own edit is a leaf: still the same change.
    const labels = setEntry(
      emptyDraft(),
      { path: ['metadata', 'labels'], control: { type: 'map' } },
      { app: 'web', team: 'core' },
      parse(live)
    );
    expect(
      textMeansDraft(live, live.replace('    tier: front\n', '    team: core\n'), labels)
    ).toBe(true);
  });

  it('keeps the base of an edit the Overview wrote whole when the YAML edits inside it', () => {
    const whole = setEntry(
      emptyDraft(),
      { path: ['metadata', 'labels'], control: { type: 'map' } },
      { app: 'web', tier: 'front', team: 'core' },
      parse(live)
    );
    const typed = draftOf(live.replace('app: web', 'app: api'));
    const kept = keepBases(typed, whole);
    expect(getEntry(kept, ['metadata', 'labels', 'app'])?.base).toBe('web');
  });

  it('refuses a Secret typed over another kind of object, and a Secret on either side', () => {
    expect(
      draftFromYaml(live, 'kind: Secret\nmetadata:\n  name: x\ndata:\n  a: eA==\n')
    ).toMatchObject({
      ok: false
    });
  });

  it('reports YAML that does not parse, or is not an object, and never throws', () => {
    const broken = draftFromYaml(live, 'a: [1, 2');
    expect(broken).toMatchObject({ ok: false });
    expect((broken as { message: string }).message).toMatch(/not valid YAML/);
    expect(draftFromYaml(live, '- a\n- b')).toMatchObject({ ok: false });
    expect(draftFromYaml(live, '')).toMatchObject({ ok: false });
  });

  it('refuses an edit to a Secret', () => {
    const secret = 'kind: Secret\nmetadata:\n  name: s\ndata:\n  a: eA==\n';
    expect(draftFromYaml(secret, secret.replace('eA==', 'eQ=='))).toMatchObject({ ok: false });
  });
});
