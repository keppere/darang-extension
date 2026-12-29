import { describe, expect, it } from 'vitest';
import { changesDatabase, leavesSessionState, mayOpenTransaction } from './sessionState';

describe('leavesSessionState', () => {
  it.each([
    "SET time_zone = '+05:00'",
    'SET @n = 1',
    'SET NAMES utf8mb4',
    'SET autocommit = 0',
    'set transaction isolation level serializable',
    'SELECT 1; SET @n = 1',
    '-- note\nSET @n = 1',
    '/*!40101 SET NAMES utf8 */',
    'CREATE TEMPORARY TABLE t (id int)',
    'CREATE OR REPLACE TEMPORARY TABLE t (id int)',
    "PREPARE s FROM 'SELECT 1'",
    'LOCK TABLES t WRITE',
    'FLUSH TABLES WITH READ LOCK',
    "SELECT GET_LOCK('a', 1)",
    'SELECT @n := id FROM t',
    'SELECT id INTO @n FROM t',
    'CALL p(1, @total)',
    'SET GLOBAL max_connections = 10, SESSION time_zone = DEFAULT',
    'SELECT @`my n` := 1',
    "SELECT @'my n' := 1"
  ])('is true for %j', sql => expect(leavesSessionState(sql)).toBe(true));

  it.each([
    'SELECT 1',
    'UPDATE t SET a = 1',
    "SELECT 'SET @n = 1', 'GET_LOCK(1)'",
    '/* SET @n = 1 */ SELECT 1',
    'SET GLOBAL max_connections = 10',
    'SET PERSIST max_connections = 10',
    'SET @@GLOBAL.max_connections = 10',
    "SET PASSWORD = 'x'",
    'CREATE TABLE t (id int)',
    'BEGIN',
    'CALL p(1)'
  ])('is false for %j', sql => expect(leavesSessionState(sql)).toBe(false));
});

describe('mayOpenTransaction', () => {
  it.each([
    'BEGIN',
    'start transaction',
    'SELECT 1; BEGIN',
    'CALL p()',
    'COMMIT AND CHAIN',
    "XA START 'x'"
  ])('asks after %j', sql => expect(mayOpenTransaction(sql)).toBe(true));
  it.each(['SELECT 1', 'COMMIT', "SELECT 'BEGIN'"])('does not ask after %j', sql =>
    expect(mayOpenTransaction(sql)).toBe(false)
  );
});

describe('changesDatabase', () => {
  it.each([
    'USE shop',
    'use `my shop`;',
    'SELECT 1; USE shop',
    '/*!40000 USE shop */',
    '-- x\nUSE shop'
  ])('is true for %j', sql => expect(changesDatabase(sql)).toBe(true));
  it.each([
    'SELECT 1',
    "SELECT 'USE shop'",
    'SELECT * FROM t USE INDEX (i)',
    '/* USE shop */ SELECT 1'
  ])('is false for %j', sql => expect(changesDatabase(sql)).toBe(false));
});
