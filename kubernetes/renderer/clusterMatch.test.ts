import { describe, expect, it } from 'vitest';
import { clusterMatchesText } from './clusterMatch';

const cluster = {
  name: 'Staging EU',
  serverUrl: 'https://10.0.0.5:6443',
  contextName: 'gke_acme_staging'
};

describe('clusterMatchesText', () => {
  it('finds a cluster by name, address or context, ignoring case and padding', () => {
    expect(clusterMatchesText(cluster, ' staging e ')).toBe(true);
    expect(clusterMatchesText(cluster, '10.0.0.5')).toBe(true);
    expect(clusterMatchesText(cluster, 'GKE_ACME')).toBe(true);
  });

  it('matches everything for an empty query and nothing unrelated', () => {
    expect(clusterMatchesText(cluster, '  ')).toBe(true);
    expect(clusterMatchesText(cluster, 'warehouse')).toBe(false);
  });
});
