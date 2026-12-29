/**
 * The SSL modes against a live MySQL server (`MYSQL_TEST_URL`, or `MYSQL_TEST`
 * in .env).
 *
 * MySQL's auto-generated server certificate names no host at all
 * (CN `MySQL_Server_…_Auto_Generated_Server_Certificate`, no SAN), so it is the
 * "trusted CA, wrong name" case: verify-ca must accept it and verify-full must
 * refuse it. The server sends its CA with the certificate, which is how the
 * test gets one to trust.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { X509Certificate } from 'crypto';
import type { DetailedPeerCertificate, TLSSocket } from 'tls';
import mysql from 'mysql2/promise';
import { MySQLAdapter } from './MySQLAdapter';
import type { ConnectionConfig, SslConfig } from '@shared/types/connection.types';

try {
  process.loadEnvFile(path.resolve(__dirname, '../../../.env'));
} catch {
  // No .env: rely on the environment.
}
const url = process.env.MYSQL_TEST_URL ?? process.env.MYSQL_TEST;

const toPem = (der: Buffer) => new X509Certificate(der).toString();

describe.skipIf(!url)('MySQL SSL modes against a live server', () => {
  const parsed = new URL(url ?? 'mysql://localhost');
  const password = decodeURIComponent(parsed.password);
  const base: ConnectionConfig = {
    id: 'tls-test',
    name: 'tls-test',
    dialect: 'mysql',
    host: parsed.hostname,
    port: Number(parsed.port) || 3306,
    user: decodeURIComponent(parsed.username)
  } as ConnectionConfig;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mysql-tls-'));
  let caPath = '';
  let leafPath = '';

  beforeAll(async () => {
    const conn = await mysql.createConnection({
      host: base.host,
      port: base.port,
      user: base.user,
      password,
      ssl: { rejectUnauthorized: false }
    });
    const socket = (conn as unknown as { connection: { stream: TLSSocket } }).connection.stream;
    const leaf = socket.getPeerCertificate(true);
    let root: DetailedPeerCertificate = leaf;
    while (root.issuerCertificate && root.issuerCertificate !== root) root = root.issuerCertificate;
    await conn.end();
    if (root === leaf) throw new Error('The server did not send its CA certificate.');
    caPath = path.join(tmp, 'ca.pem');
    leafPath = path.join(tmp, 'leaf.pem');
    fs.writeFileSync(caPath, toPem(root.raw));
    fs.writeFileSync(leafPath, toPem(leaf.raw));
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const open: MySQLAdapter[] = [];
  afterEach(async () => {
    for (const a of open.splice(0)) await a.disconnect().catch(() => {});
  });

  const connect = async (sslConfig: SslConfig, over: Partial<ConnectionConfig> = {}) => {
    const adapter = new MySQLAdapter();
    open.push(adapter);
    await adapter.connect({ ...base, sslConfig, ...over }, password);
  };

  it('without TLS, logs in to a server that has not cached the password yet', async () => {
    const admin = await mysql.createConnection({
      host: base.host,
      port: base.port,
      user: base.user,
      password,
      ssl: { rejectUnauthorized: false }
    });
    // Empties the caching_sha2_password cache, so the next login is a full one.
    await admin.query('FLUSH PRIVILEGES');
    await admin.end();
    await expect(connect({ mode: 'disable' })).resolves.toBeUndefined();
  });

  it('a refused login names the error of the server', async () => {
    const adapter = new MySQLAdapter();
    await expect(
      adapter.connect({ ...base, sslConfig: { mode: 'require' } }, 'not the password')
    ).rejects.toMatchObject({
      code: 'ER_ACCESS_DENIED_ERROR',
      message: expect.stringMatching(
        /Access denied.*\(ER_ACCESS_DENIED_ERROR, 1045, SQLSTATE 28000\)/
      )
    });
  });

  it('require connects without checking the certificate', async () => {
    await expect(connect({ mode: 'require' })).resolves.toBeUndefined();
  });

  it('verify-ca accepts a certificate from the trusted CA whose name does not match', async () => {
    await expect(connect({ mode: 'verify-ca', caCertPath: caPath })).resolves.toBeUndefined();
  });

  it('verify-ca still refuses a certificate the CA did not sign', async () => {
    await expect(connect({ mode: 'verify-ca', caCertPath: leafPath })).rejects.toThrow();
  });

  it('verify-full refuses a certificate that does not name the host', async () => {
    await expect(connect({ mode: 'verify-full', caCertPath: caPath })).rejects.toThrow(
      /127\.0\.0\.1 is not in the cert/i
    );
  });

  it('through a tunnel, verify-full checks the real server name, not 127.0.0.1', async () => {
    // What the DB worker hands the adapter for a tunnelled connection.
    const tunnelled = { host: base.host, port: base.port, tlsServername: 'db.example.com' };
    await expect(connect({ mode: 'verify-full', caCertPath: caPath }, tunnelled)).rejects.toThrow(
      /db\.example\.com/
    );
    // And the connection itself goes through: only the name is wrong.
    await expect(connect({ mode: 'verify-ca', caCertPath: caPath }, tunnelled)).resolves.toBe(
      undefined
    );
  });
});
