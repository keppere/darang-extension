import { describe, expect, it } from 'vitest';
import { leavesSessionState } from './sessionState';

describe('leavesSessionState', () => {
  it.each([
    'SET search_path TO s2',
    '-- my schema\nset role reader;',
    'SET SESSION statement_timeout = 0',
    "SELECT set_config('search_path', '', false)",
    'CREATE TEMP TABLE t (id int)',
    'create local temporary table t as select 1',
    'SELECT * INTO TEMP t FROM items',
    'PREPARE p AS SELECT 1',
    'LISTEN jobs',
    'DECLARE c CURSOR WITH HOLD FOR SELECT 1',
    'SELECT pg_advisory_lock(1)',
    'SELECT 1; SET search_path TO s2',
    'CREATE OR REPLACE TEMP VIEW v AS SELECT 1',
    'CREATE TABLE pg_temp.t (id int)',
    "SELECT '--', set_config('search_path', 's2', false)"
  ])('is true for %s', sql => expect(leavesSessionState(sql)).toBe(true));

  it.each([
    'SELECT * FROM settings',
    'UPDATE t SET a = 1',
    'SET LOCAL search_path TO s2',
    'SET TRANSACTION READ ONLY',
    "PREPARE TRANSACTION 'x'",
    'CREATE TABLE temp_notes (id int)',
    'SELECT * INTO template_copy FROM items',
    'SELECT pg_advisory_xact_lock(1)',
    'BEGIN',
    '-- SET search_path TO s2\nSELECT 1',
    "INSERT INTO log VALUES ('set_config(1)')"
  ])('is false for %s', sql => expect(leavesSessionState(sql)).toBe(false));
});
