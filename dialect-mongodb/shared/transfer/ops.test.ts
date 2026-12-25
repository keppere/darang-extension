import { describe, expect, it } from 'vitest';
import { isMongoJobId, MONGO_JOB_PARSERS } from './ops';

const target = { database: 'shop', collection: 'orders' };
const csvLayout = {
  kind: 'csv',
  delimiter: ',',
  hasHeader: true,
  columns: [{ name: 'a', type: 'int' }],
  emptyCells: 'omit',
  isUnguarding: false
};
const importRequest = {
  ...target,
  filePath: '/tmp/a.csv',
  layout: csvLayout,
  existingIds: 'report',
  isNewCollection: false
};
const exportRequest = {
  ...target,
  filePath: '/tmp/a.csv',
  source: { kind: 'find' },
  format: { kind: 'csv', fields: ['a.b'], delimiter: ';', hasHeader: true }
};

describe('MONGO_JOB_PARSERS', () => {
  it('knows its own jobs only', () => {
    expect(isMongoJobId('mongo.export')).toBe(true);
    expect(isMongoJobId('constructor')).toBe(false);
    expect(isMongoJobId(undefined)).toBe(false);
  });

  it('takes requests that fit', () => {
    expect(MONGO_JOB_PARSERS['mongo.import'](importRequest)).toEqual(importRequest);
    expect(MONGO_JOB_PARSERS['mongo.export'](exportRequest)).toMatchObject(exportRequest);
  });

  it.each([
    ['no path', { filePath: '' }],
    ['a path with a NUL', { filePath: '/tmp/a\0b' }],
    ['an unknown rule for ids', { existingIds: 'overwrite' }],
    ['an unknown separator', { layout: { ...csvLayout, delimiter: '"' } }],
    ['an unknown type', { layout: { ...csvLayout, columns: [{ name: 'a', type: 'code' }] } }],
    ['an unknown layout', { layout: { kind: 'xml' } }]
  ])('refuses an import with %s', (_what, change) => {
    expect(() => MONGO_JOB_PARSERS['mongo.import']({ ...importRequest, ...change })).toThrow();
  });

  it.each([
    ['no CSV field', { format: { ...exportRequest.format, fields: [] } }],
    ['an unknown format', { format: { kind: 'bson' } }],
    ['an unknown source', { source: { kind: 'mapReduce' } }]
  ])('refuses an export with %s', (_what, change) => {
    expect(() => MONGO_JOB_PARSERS['mongo.export']({ ...exportRequest, ...change })).toThrow();
  });
});
