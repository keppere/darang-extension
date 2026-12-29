import { describe, expect, it } from 'vitest';
import {
  readColumnAttributes,
  readColumnDefault,
  readFulltextParsers,
  readOnUpdate
} from './mysqlCatalog';

const text = 'varchar(20)';

describe('readColumnDefault', () => {
  it.each([
    ['no default', text, null, '', undefined],
    ['an empty text', text, '', '', "''"],
    ['a text', text, 'True story', '', 'True story'],
    ['a text that reads as a keyword', text, 'CURRENT_DATE', '', "'CURRENT_DATE'"],
    ['a text that reads as nothing', text, 'NULL', '', "'NULL'"],
    ['a text with quotes', text, "'q'", '', "'''q'''"],
    ['an expression', 'char(36)', 'uuid()', 'DEFAULT_GENERATED', '(uuid())'],
    [
      'an escaped expression',
      text,
      "lower(_utf8mb4\\'A\\')",
      'DEFAULT_GENERATED',
      "(lower(_utf8mb4'A'))"
    ],
    [
      'a timestamp',
      'datetime(6)',
      'CURRENT_TIMESTAMP(6)',
      'DEFAULT_GENERATED',
      'CURRENT_TIMESTAMP(6)'
    ],
    ['a bit', 'bit(1)', "b'1'", '', "b'1'"],
    ['bytes', 'binary(4)', '0x6162', '', '0x6162']
  ])('MySQL: %s', (_what, type, defaultValue, extra, shown) => {
    expect(readColumnDefault({ type, defaultValue, extra }, false)).toBe(shown);
  });

  it.each([
    ['no default', text, 'NULL', undefined],
    ['an empty text', text, "''", "''"],
    ['a text with an apostrophe and a backslash', text, "'it''s a \\\\ b'", "it's a \\ b"],
    ['a text that reads as nothing', text, "'NULL'", "'NULL'"],
    ['an expression', 'char(36)', 'uuid()', '(uuid())'],
    ['a timestamp', 'timestamp', 'current_timestamp()', 'current_timestamp()'],
    ['a number', 'int(11)', '5', '5']
  ])('MariaDB: %s', (_what, type, defaultValue, shown) => {
    expect(readColumnDefault({ type, defaultValue, extra: '' }, true)).toBe(shown);
  });
});

it('reads the options the editor has no field for', () => {
  expect(readOnUpdate('DEFAULT_GENERATED on update CURRENT_TIMESTAMP(6)')).toBe(
    'CURRENT_TIMESTAMP(6)'
  );
  expect(readColumnAttributes('STORED GENERATED INVISIBLE')).toBe('INVISIBLE');
  expect(readColumnAttributes('', '`age` >= 0')).toBe('CHECK (`age` >= 0)');
  expect(readColumnAttributes('auto_increment')).toBeUndefined();
  expect([
    ...readFulltextParsers(
      '  FULLTEXT KEY `ft` (`body`) /*!50100 WITH PARSER `ngram` */ ,\n  KEY `k` (`a`)'
    )
  ]).toEqual([['ft', 'ngram']]);
});
