import { describe, expect, it } from 'vitest';
import { hasMongoOption, readMongoOptions, writeMongoOptions } from './mongoUriOptions';

describe('readMongoOptions', () => {
  it('matches names without case and writes them in MongoDB spelling', () => {
    const { options, ignored } = readMongoOptions('REPLICASET=rs0&w=majority');
    expect(options).toEqual([
      ['replicaSet', 'rs0'],
      ['w', 'majority']
    ]);
    expect(ignored).toEqual([]);
    expect(writeMongoOptions(options)).toBe('replicaSet=rs0&w=majority');
  });

  it.each([
    'tlsCAFile=/etc/passwd',
    'tlsInsecure=true',
    'tlsCertificateKeyFilePassword=x',
    'proxyHost=evil.example',
    'authMechanismProperties=ENVIRONMENT:azure',
    'nonsense=1'
  ])('refuses %s and names it', entry => {
    expect(readMongoOptions(entry)).toEqual({ options: [], ignored: [entry.split('=')[0]] });
  });

  it('keeps the first of a repeated option, and every readPreferenceTags in order', () => {
    const { options } = readMongoOptions('w=1&w=2&readPreferenceTags=dc:ny&readPreferenceTags=');
    expect(options).toEqual([
      ['w', '1'],
      ['readPreferenceTags', 'dc:ny'],
      ['readPreferenceTags', '']
    ]);
  });

  it('drops snappy alone from the compressors', () => {
    expect(readMongoOptions('compressors=snappy')).toEqual({
      options: [],
      ignored: ['compressors=snappy']
    });
  });

  it('reads options typed on several lines', () => {
    expect(readMongoOptions(' replicaSet=rs0 \n w=1 ').options).toHaveLength(2);
    expect(readMongoOptions(undefined)).toEqual({ options: [], ignored: [] });
  });
});

describe('hasMongoOption', () => {
  it('finds any of the names', () => {
    const { options } = readMongoOptions('replicaSet=rs0');
    expect(hasMongoOption(options, 'directConnection', 'replicaSet')).toBe(true);
    expect(hasMongoOption(options, 'directConnection')).toBe(false);
  });
});
