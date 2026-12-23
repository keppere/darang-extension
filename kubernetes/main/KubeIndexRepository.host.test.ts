import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

let db: Database.Database;
vi.mock('@electron/utils/LocalDatabase', () => ({ getLocalDb: () => db }));

import { KubeIndexRepository as Index } from './KubeIndexRepository';

const entry = (
  kind: string,
  name: string,
  namespace?: string,
  resource = `${kind.toLowerCase()}s`
) => ({
  group: kind === 'Deployment' ? 'apps' : '',
  version: 'v1',
  resource,
  kind,
  name,
  ...(namespace ? { namespace } : {})
});

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE connections (id TEXT PRIMARY KEY, userId TEXT NOT NULL, name TEXT NOT NULL, dialect TEXT, isDeleted INTEGER DEFAULT 0);
    CREATE TABLE kube_index (userId TEXT NOT NULL, connectionId TEXT NOT NULL, grp TEXT NOT NULL, version TEXT NOT NULL, resource TEXT NOT NULL, kind TEXT NOT NULL, namespace TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, indexedAt INTEGER NOT NULL, PRIMARY KEY (userId, connectionId, grp, resource, namespace, name));
    CREATE TABLE kube_index_runs (userId TEXT NOT NULL, connectionId TEXT NOT NULL, indexedAt INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (userId, connectionId));
  `);
  const c = db.prepare('INSERT INTO connections (id, userId, name) VALUES (?, ?, ?)');
  c.run('k1', 'u', 'prod-eks');
  c.run('k2', 'u', 'staging');
  c.run('k3', 'other', 'theirs');
});

describe('KubeIndexRepository', () => {
  it('finds objects by name, kind or namespace, with every word, ignoring case', () => {
    Index.replace('u', 'k1', [
      entry('Deployment', 'payments-api', 'payments'),
      entry('Pod', 'payments-api-7d9', 'payments'),
      entry('Pod', 'cart-1', 'checkout')
    ]);
    expect(
      Index.search('u', 'PAYMENTS')
        .map(h => h.name)
        .sort()
    ).toEqual(['payments-api', 'payments-api-7d9']);
    expect(Index.search('u', 'deployment payments').map(h => h.name)).toEqual(['payments-api']);
    expect(Index.search('u', 'checkout').map(h => h.name)).toEqual(['cart-1']);
    expect(Index.search('u', 'zzz')).toEqual([]);
    expect(Index.search('u', '   ')).toEqual([]);
  });

  it('puts a name that starts with the word first, then the shorter', () => {
    Index.replace('u', 'k1', [
      entry('Pod', 'my-api-long-name', 'a'),
      entry('Pod', 'api-1', 'a'),
      entry('Pod', 'api', 'a')
    ]);
    expect(Index.search('u', 'api').map(h => h.name)).toEqual(['api', 'api-1', 'my-api-long-name']);
  });

  it('says which cluster each hit is in, and carries what is needed to open it', () => {
    Index.replace('u', 'k1', [entry('Deployment', 'web', 'a')], 1234);
    expect(Index.search('u', 'web')[0]).toEqual({
      clusterId: 'k1',
      clusterName: 'prod-eks',
      group: 'apps',
      version: 'v1',
      resource: 'deployments',
      kind: 'Deployment',
      namespace: 'a',
      name: 'web',
      indexedAt: 1234
    });
  });

  it('omits the namespace of a cluster-wide object', () => {
    Index.replace('u', 'k1', [entry('Node', 'ip-10-0-0-1')]);
    expect(Index.search('u', 'ip-10')[0]).not.toHaveProperty('namespace');
  });

  it('replaces what it knew of one cluster and leaves the others', () => {
    Index.replace('u', 'k1', [entry('Pod', 'old', 'a')]);
    Index.replace('u', 'k2', [entry('Pod', 'keep', 'a')]);
    Index.replace('u', 'k1', [entry('Pod', 'new', 'a')]);
    expect(Index.search('u', 'old')).toEqual([]);
    expect(Index.search('u', 'new')).toHaveLength(1);
    expect(Index.search('u', 'keep')).toHaveLength(1);
  });

  it("is one user's own, and never shows a deleted cluster", () => {
    Index.replace('u', 'k1', [entry('Pod', 'mine', 'a')]);
    Index.replace('other', 'k3', [entry('Pod', 'mine', 'a')]);
    expect(Index.search('u', 'mine').map(h => h.clusterId)).toEqual(['k1']);
    db.prepare("UPDATE connections SET isDeleted = 1 WHERE id = 'k1'").run();
    expect(Index.search('u', 'mine')).toEqual([]);
  });

  it('treats % and _ in a query as the characters they are', () => {
    Index.replace('u', 'k1', [
      entry('Pod', 'a_b', 'x'),
      entry('Pod', 'axb', 'x'),
      entry('Pod', '100%', 'x')
    ]);
    expect(Index.search('u', 'a_b').map(h => h.name)).toEqual(['a_b']);
    expect(Index.search('u', '%').map(h => h.name)).toEqual(['100%']);
  });

  it('records when a cluster was last read', () => {
    expect(Index.lastRun('u', 'k1')).toBeNull();
    Index.replace('u', 'k1', [], 99);
    expect(Index.lastRun('u', 'k1')).toBe(99);
  });

  it('limits the answer', () => {
    Index.replace(
      'u',
      'k1',
      Array.from({ length: 30 }, (_, i) => entry('Pod', `p${i}`, 'a'))
    );
    expect(Index.search('u', 'p', 10)).toHaveLength(10);
  });
});
