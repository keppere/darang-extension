import { describe, expect, it } from 'vitest';
import { looksLikeKubeconfig } from './kubeconfigText';

describe('a pasted kubeconfig', () => {
  const kubeconfig = `apiVersion: v1
kind: Config
current-context: prod
clusters:
  - name: prod
    cluster: { server: 'https://api.example.com' }
users:
  - name: admin
    user: { token: abc }
contexts:
  - name: prod
    context: { cluster: prod, user: admin }
`;

  it('is not mistaken for anything else, and nothing else is mistaken for it', () => {
    expect(looksLikeKubeconfig(kubeconfig)).toBe(true);
    expect(looksLikeKubeconfig('postgres://app@db:5432/shop')).toBe(false);
    expect(looksLikeKubeconfig('ssh deploy@10.0.0.5')).toBe(false);
    // The words alone are not enough: it has to be a Config with clusters or contexts.
    expect(
      looksLikeKubeconfig(
        JSON.stringify({ apiVersion: 'v1', kind: 'Config', clusters: [], contexts: [] }, null, 2)
      )
    ).toBe(true);
    expect(looksLikeKubeconfig('{"kind": "Config"}')).toBe(false);
    expect(looksLikeKubeconfig('kind: Config')).toBe(false);
    expect(looksLikeKubeconfig('kind: Pod\nclusters:\n  - a')).toBe(false);
  });

  it('accepts a quoted kind', () => {
    expect(looksLikeKubeconfig('kind: "Config"\nclusters: []')).toBe(true);
  });
});
