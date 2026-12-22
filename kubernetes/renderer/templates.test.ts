import { describe, it, expect } from 'vitest';
import { parseAllDocuments } from 'yaml';
import { KUBE_TEMPLATES } from './templates';

describe('KUBE_TEMPLATES', () => {
  it('has a unique id each', () => {
    expect(new Set(KUBE_TEMPLATES.map(t => t.id)).size).toBe(KUBE_TEMPLATES.length);
  });

  for (const template of KUBE_TEMPLATES.filter(t => t.id !== 'blank')) {
    it(`${template.label} is valid and names its kind, with and without a namespace`, () => {
      for (const namespace of ['', 'shop']) {
        const docs = parseAllDocuments(template.yaml(namespace));
        expect(docs[0].errors).toEqual([]);
        const doc = docs[0].toJS() as {
          apiVersion?: string;
          kind?: string;
          metadata?: { name?: string; namespace?: string };
        };
        expect(doc.apiVersion).toBeTruthy();
        expect(doc.kind).toBeTruthy();
        expect(doc.metadata?.name).toBeTruthy();
        if (doc.kind === 'Namespace') expect(doc.metadata?.namespace).toBeUndefined();
        else expect(doc.metadata?.namespace).toBe(namespace || undefined);
      }
    });
  }

  it('the blank one is only comments', () => {
    const docs = parseAllDocuments(KUBE_TEMPLATES[0].yaml(''));
    expect(docs.every(d => d.toJS() == null)).toBe(true);
  });
});
