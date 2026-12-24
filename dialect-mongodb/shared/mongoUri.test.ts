import { describe, expect, it } from 'vitest';
import { formatMongoUri, parseMongoUri } from './mongoUri';

describe('parseMongoUri', () => {
  it('reads one host, the login, the database and TLS', () => {
    expect(parseMongoUri('mongodb://app:p%40ss@db.example.com:27018/shop?tls=true')).toEqual({
      dialect: 'mongodb',
      host: 'db.example.com',
      port: 27018,
      user: 'app',
      password: 'p@ss',
      database: 'shop',
      ssl: true,
      sslMode: 'verify-full',
      // Without authSource, the URI's database is where the user is defined.
      mongoOptions: { authSource: 'shop' }
    });
  });

  it('says nothing about TLS when the URI does not, and takes the default port', () => {
    expect(parseMongoUri('mongodb://localhost')).toEqual({
      dialect: 'mongodb',
      host: 'localhost',
      port: 27017,
      mongoOptions: {}
    });
    expect(parseMongoUri('mongodb://localhost/?ssl=false')).toMatchObject({
      ssl: false,
      sslMode: 'disable'
    });
  });

  it('keeps every seed, IPv6 ones included', () => {
    const info = parseMongoUri('mongodb://a:1,[::1]:2,c/?replicaSet=rs0');
    expect(info).toMatchObject({ host: 'a', port: 1 });
    expect(info?.mongoOptions).toEqual({
      servers: 'several',
      seeds: '[::1]:2, c:27017',
      uriOptions: 'replicaSet=rs0'
    });
  });

  it('reads an SRV name: no port, TLS on, and no guess at where the user is defined', () => {
    const info = parseMongoUri('mongodb+srv://app:x@cluster0.example.net/shop?retryWrites=true');
    expect(info).toMatchObject({ host: 'cluster0.example.net', port: 0, sslMode: 'verify-full' });
    expect(info?.mongoOptions).toEqual({ servers: 'srv', uriOptions: 'retryWrites=true' });
    expect(parseMongoUri('mongodb+srv://a.example.net/?tls=false')).toMatchObject({ ssl: false });
  });

  it.each(['tlsAllowInvalidCertificates', 'tlsInsecure'])('takes %s for "Require"', option => {
    const info = parseMongoUri(`mongodb://h/?tls=true&${option}=true`);
    expect(info).toMatchObject({ ssl: true, sslMode: 'require', mongoOptions: {} });
    expect(info?.mongoOptions?.ignoredUriOptions).toBeUndefined();
    expect(parseMongoUri(`mongodb://h/?tls=true&${option}=false`)?.sslMode).toBe('verify-full');
    expect(parseMongoUri(`mongodb+srv://h.example.net/?${option}=true`)?.sslMode).toBe('require');
  });

  it.each([
    'mongosh "mongodb://app:x@h:27018/shop?w=1"',
    "mongosh 'mongodb://app:x@h:27018/shop?w=1' --quiet",
    'mongosh mongodb://app:x@h:27018/shop?w=1 --username other',
    'mongo "mongodb://app:x@h:27018/shop?w=1"'
  ])('takes the URI out of a shell command: %s', text => {
    expect(parseMongoUri(text)).toEqual(parseMongoUri('mongodb://app:x@h:27018/shop?w=1'));
  });

  it('names what it leaves out, never the values', () => {
    const info = parseMongoUri(
      'mongodb://h/?tlsAllowInvalidCertificates=true&proxyPassword=hunter2&compressors=snappy,zlib&w=majority'
    );
    expect(info?.mongoOptions).toEqual({
      uriOptions: 'compressors=zlib&w=majority',
      ignoredUriOptions: ['tlsAllowInvalidCertificates', 'proxyPassword', 'compressors=snappy']
    });
    expect(JSON.stringify(info)).not.toContain('hunter2');
  });

  it('keeps the name of a sign-in method it does not support, so that it is refused', () => {
    expect(parseMongoUri('mongodb://u@h/?authMechanism=gssapi')?.mongoOptions).toEqual({
      authMechanism: 'GSSAPI'
    });
  });

  it('takes a password with an unescaped @ or %', () => {
    expect(parseMongoUri('mongodb://app:a@b%@h/')).toMatchObject({ host: 'h', password: 'a@b%' });
  });

  it.each([
    'mongodb://user:12/34@host/db',
    'mongodb://user:12?34@host/db',
    'mongodb://user:12#34@host/db',
    'mongodb://user:p@ss/word@host/db',
    'mongodb+srv://user:a/b@host.example.net/db'
  ])('asks for a percent-encoded password in %s', uri => {
    expect(parseMongoUri(uri)).toEqual({
      dialect: 'mongodb',
      problem: expect.stringContaining('%2F') as string
    });
  });

  it('takes an @ in an option value', () => {
    expect(parseMongoUri('mongodb://h/?appName=a@b')?.mongoOptions?.uriOptions).toBe(
      'appName=a%40b'
    );
  });

  it.each(['postgresql://h/db', 'mongodb://'])('leaves %s alone', uri => {
    expect(parseMongoUri(uri)).toBeNull();
  });

  it.each(['mongodb://a:99999', 'mongodb+srv://a,b/', 'mongodb://%2Ftmp%2Fmongodb-27017.sock'])(
    'refuses %s',
    uri => {
      const { host, problem } = parseMongoUri(uri) ?? {};
      expect(host).toBeUndefined();
      expect(problem).toBeTruthy();
    }
  );
});

describe('formatMongoUri', () => {
  it.each([
    'mongodb://localhost:27017',
    'mongodb://app@db.example.com:27018/shop?authSource=shop',
    'mongodb://a:1,[::1]:2/?replicaSet=rs0&tls=true',
    'mongodb+srv://app@cluster0.example.net/shop?retryWrites=true',
    'mongodb+srv://cluster0.example.net/?tls=false',
    'mongodb://ann@ldap.example.com:27017/?authMechanism=PLAIN&authSource=%24external&tls=true'
  ])('writes %s back as it was read', uri => {
    const { sslMode, ...info } = parseMongoUri(uri) ?? {};
    expect(formatMongoUri({ ...info, sslConfig: { mode: sslMode ?? 'disable' } })).toBe(uri);
  });

  it('says where the user is defined when the URI has a database, or a reader would guess wrong', () => {
    const uri = formatMongoUri({ host: 'h', port: 27017, user: 'root', database: 'shop' });
    expect(uri).toBe('mongodb://root@h:27017/shop?authSource=admin');
  });

  it('escapes the login and leaves a missing password out', () => {
    expect(formatMongoUri({ host: 'h', port: 1, user: 'a:b', password: 'p@/' })).toBe(
      'mongodb://a%3Ab:p%40%2F@h:1'
    );
  });
});
