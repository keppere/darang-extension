import { describe, it, expect } from 'vitest';
import type { ServerIdentity } from '@host/main/backup';
import {
  canCreateDatabase,
  checkPgCompatibility,
  findPgInaccessibleTables,
  majorOf,
  pgVersionNote
} from './pgServerInfo';

const id = (series: string, pin: string): ServerIdentity => ({
  flavor: 'postgresql',
  version: `${series}.1`,
  series,
  pin,
  maxAllowedPacket: 0
});

describe('majorOf', () => {
  it('reads the release from server_version_num', () => {
    expect(majorOf(160004)).toBe(16);
    expect(majorOf(170000)).toBe(17);
    expect(majorOf(130012)).toBe(13);
  });
});

describe('checkPgCompatibility', () => {
  it('accepts two different servers of a supported release, in either direction', () => {
    expect(checkPgCompatibility(id('16', 'a'), id('17', 'b'))).toBeNull();
    expect(checkPgCompatibility(id('17', 'a'), id('15', 'b'))).toBeNull();
    expect(checkPgCompatibility(id('13', 'a'), id('13', 'b'))).toBeNull();
  });

  it('refuses one server mirrored onto itself', () => {
    expect(checkPgCompatibility(id('16', 'sysid:1'), id('16', 'sysid:1'))).toMatch(/same server/);
  });

  it('refuses a release older than 13 on either side', () => {
    expect(checkPgCompatibility(id('12', 'a'), id('16', 'b'))).toMatch(/source is PostgreSQL 12/);
    expect(checkPgCompatibility(id('16', 'a'), id('11', 'b'))).toMatch(
      /destination is PostgreSQL 11/
    );
  });

  it('refuses another kind of server', () => {
    expect(checkPgCompatibility(id('16', 'a'), { ...id('8', 'b'), flavor: 'mysql' })).toMatch(
      /PostgreSQL server can be mirrored onto a PostgreSQL server/
    );
  });
});

describe('pgVersionNote', () => {
  it('says nothing for equal releases, warns for an older destination, reassures for a newer one', () => {
    expect(pgVersionNote(id('16', 'a'), id('16', 'b'))).toBeNull();
    expect(pgVersionNote(id('16', 'a'), id('14', 'b'))).toMatch(/older than the source/);
    expect(pgVersionNote(id('14', 'a'), id('16', 'b'))).toMatch(/safe direction/);
  });
});

describe('findPgInaccessibleTables', () => {
  const rows = [
    { schema: 'public', name: 'ok', no_select: 'f', rls: 'f' },
    { schema: 'public', name: 'denied', no_select: 't', rls: 'f' },
    { schema: 'app', name: 'guarded', no_select: 'f', rls: 't' },
    { schema: 'app', name: 'not_in_the_job', no_select: 't', rls: 'f' }
  ];
  const query = async () => ({ rows });
  const tables = [
    { kind: 'table' as const, schema: 'public', name: 'ok' },
    { kind: 'table' as const, schema: 'public', name: 'denied' },
    { kind: 'table' as const, schema: 'app', name: 'guarded' }
  ];

  it('names a table the account cannot select from, and one whose row level security would hide rows', async () => {
    const blocked = await findPgInaccessibleTables(query, tables);
    expect(blocked).toEqual([
      'public.denied',
      'app.guarded (row level security may hide rows from this account)'
    ]);
  });

  it('asks nothing when there are no tables', async () => {
    let asked = false;
    await findPgInaccessibleTables(async () => ((asked = true), { rows: [] }), []);
    expect(asked).toBe(false);
  });
});

describe('canCreateDatabase', () => {
  const answering = (rows: Record<string, unknown>[]) => async () => ({ rows });

  it('reads the right from the catalog', async () => {
    expect(await canCreateDatabase(answering([{ ok: true }]))).toBe(true);
    expect(await canCreateDatabase(answering([{ ok: 'f' }]))).toBe(false);
  });

  it('does not know when the catalog does not say', async () => {
    expect(await canCreateDatabase(answering([]))).toBeNull();
    expect(await canCreateDatabase(() => Promise.reject(new Error('denied')))).toBeNull();
  });

  it('is not an answer when the server is gone', async () => {
    const gone = new Error('Connection terminated unexpectedly');
    await expect(canCreateDatabase(() => Promise.reject(gone))).rejects.toBe(gone);
  });
});
