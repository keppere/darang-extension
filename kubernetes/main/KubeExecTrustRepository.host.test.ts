import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

let db: Database.Database;
vi.mock('@electron/utils/LocalDatabase', () => ({ getLocalDb: () => db }));

import { KubeExecTrustRepository as Trust } from './KubeExecTrustRepository';

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE kube_exec_trust (userId TEXT NOT NULL, connectionId TEXT NOT NULL,
    hash TEXT NOT NULL, command TEXT NOT NULL, trustedAt TEXT NOT NULL,
    PRIMARY KEY (userId, connectionId, hash));`);
});

describe('KubeExecTrustRepository', () => {
  it('trusts nothing until told to', () => {
    expect(Trust.isTrusted('u', 'c', 'h1')).toBe(false);
  });

  it('trusts one command for one user and cluster, not another hash, cluster or user', () => {
    Trust.trust('u', 'c', 'h1', 'aws');
    expect(Trust.isTrusted('u', 'c', 'h1')).toBe(true);
    expect(Trust.isTrusted('u', 'c', 'h2')).toBe(false);
    expect(Trust.isTrusted('u', 'other', 'h1')).toBe(false);
    expect(Trust.isTrusted('someone', 'c', 'h1')).toBe(false);
  });

  it('approving twice is harmless', () => {
    Trust.trust('u', 'c', 'h1', 'aws');
    expect(() => Trust.trust('u', 'c', 'h1', 'aws')).not.toThrow();
    expect(db.prepare('SELECT COUNT(*) AS n FROM kube_exec_trust').get()).toEqual({ n: 1 });
  });

  it("clears one user's approvals for one cluster only, keeping the one named", () => {
    Trust.trust('u', 'c', 'h1', 'aws');
    Trust.trust('u', 'c', 'h2', 'gcloud');
    Trust.trust('u', 'c', 'h3', 'az');
    Trust.trust('u', 'd', 'h1', 'aws');
    Trust.trust('v', 'c', 'h1', 'aws');
    Trust.clearExcept('u', 'c', 'h3');
    expect(Trust.isTrusted('u', 'c', 'h3')).toBe(true);
    Trust.clearExcept('u', 'c');
    expect(Trust.isTrusted('u', 'c', 'h1')).toBe(false);
    expect(Trust.isTrusted('u', 'c', 'h2')).toBe(false);
    expect(Trust.isTrusted('u', 'd', 'h1')).toBe(true);
    expect(Trust.isTrusted('v', 'c', 'h1')).toBe(true);
  });
});
