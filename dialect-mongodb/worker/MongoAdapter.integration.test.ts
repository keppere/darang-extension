import * as dns from 'node:dns';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { MongoClient } from 'mongodb';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { classifyMongoConnectError, parseMongoUri } from '@ext/dialect-mongodb/shared';
import { MongoAdapter } from './MongoAdapter';
import { startSrvDns } from './testing/fakeSrvDns';
import { isFullLab, TOPOLOGIES } from './testing/mongoLab';

// Runs against the MongoDB lab of the darang repository (`e2e/mongo-lab/lab.sh up`): set MONGO_LAB_KEYS to its `.keys`
// folder. The login is the lab's own test user.
const KEYS = process.env.MONGO_LAB_KEYS;
const PASSWORD = '123456';
const TLS_NAME = 'db.example.test';
const DATABASE = `m1b_${process.pid}`;
const STANDALONE = 27117;
const PRIMARY = 27118;
const SECONDARY = 27119;
/** Nothing listens here. */
const DEAD = 1;

const keyFile = (name: string) => path.join(KEYS ?? '', name);

function config(port: number, overrides: Partial<ConnectionConfig> = {}): ConnectionConfig {
  return {
    id: 'mongo-integration',
    name: 'MongoDB',
    dialect: 'mongodb',
    host: 'localhost',
    port,
    user: 'root',
    connectTimeoutSec: 5,
    ...overrides
  };
}

const verified = { mode: 'verify-full' as const, caCertPath: keyFile('ca.pem') };

describe.skipIf(!KEYS)('MongoAdapter against the lab', () => {
  const open: MongoAdapter[] = [];

  async function connect(
    target: ConnectionConfig,
    password = PASSWORD,
    adapter = new MongoAdapter()
  ): Promise<MongoAdapter> {
    open.push(adapter);
    await adapter.connect(target, password);
    return adapter;
  }

  async function failure(target: ConnectionConfig, password = PASSWORD) {
    const err = await connect(target, password).then(
      () => undefined,
      (reason: Error & { code?: string }) => reason
    );
    if (!err) throw new Error('It connected.');
    return {
      code: err.code,
      message: err.message,
      step: classifyMongoConnectError({ code: err.code, message: err.message })
    };
  }

  async function asRoot(port: number, work: (client: MongoClient) => Promise<unknown>) {
    const client = new MongoClient(`mongodb://localhost:${port}/?directConnection=true`, {
      auth: { username: 'root', password: PASSWORD }
    });
    try {
      await work(client);
    } finally {
      await client.close();
    }
  }

  beforeAll(async () => {
    await Promise.all(
      TOPOLOGIES.map(([, port]) =>
        asRoot(port, async client => {
          const db = client.db(DATABASE);
          await db
            .collection('orders')
            .insertOne({ total: 1 }, { writeConcern: { w: 'majority' } });
          await db.createCollection('Customers');
          await db.createCollection('paid_orders', { viewOn: 'orders', pipeline: [] });
          await db.createCollection('metrics', { timeseries: { timeField: 'at' } });
        })
      )
    );
  });

  afterAll(async () => {
    await Promise.all(
      TOPOLOGIES.map(([, port]) => asRoot(port, client => client.db(DATABASE).dropDatabase()))
    );
  });

  afterEach(async () => {
    await Promise.all(open.splice(0).map(adapter => adapter.disconnect()));
  });

  describe.each(TOPOLOGIES)('%s', (_name, port) => {
    it('connects, reports its version and lists databases, collections and views', async () => {
      const adapter = await connect(config(port));
      expect(await adapter.ping()).toBe(true);
      expect(await adapter.getVersion()).toMatch(/^\d+\.\d+\.\d+$/);
      expect(await adapter.getDatabases()).toEqual(expect.arrayContaining(['admin', DATABASE]));
      // `system.views` and the buckets of the time series stay hidden.
      expect(await adapter.getTables(DATABASE)).toEqual([
        { name: 'Customers', type: 'table' },
        { name: 'metrics', type: 'table' },
        { name: 'orders', type: 'table' },
        { name: 'paid_orders', type: 'view' }
      ]);
    });

    it('tells a wrong password and a missing login apart, both at the login step', async () => {
      expect(await failure(config(port), 'wrong')).toMatchObject({
        code: 'AuthenticationFailed',
        step: 'login'
      });
      const elsewhere = { mongoOptions: { authSource: DATABASE } };
      expect(await failure(config(port, elsewhere))).toMatchObject({
        code: 'AuthenticationFailed',
        message: expect.stringContaining(`is not defined in the database "${DATABASE}"`)
      });
      expect(await failure(config(port, { user: '' }), '')).toMatchObject({
        code: 'MONGO_LOGIN_REQUIRED',
        step: 'login'
      });
    });
  });

  it.runIf(isFullLab)('shows a user with rights on one database only that one', async () => {
    const adapter = await connect(config(STANDALONE, { user: 'app' }));
    expect(await adapter.getDatabases()).not.toContain(DATABASE);
  });

  it.runIf(isFullLab)(
    'reads a secondary it connects to directly, and says that it is one',
    async () => {
      const adapter = await connect(config(SECONDARY));
      expect(await adapter.getVersion()).toMatch(/\(secondary, read-only\)$/);
      expect(await adapter.getConnectionNote()).toContain('secondary');
      expect(await adapter.getDatabases()).toContain('admin');
    }
  );

  it.runIf(isFullLab)(
    'connects through one of several servers and names the one that did not answer',
    async () => {
      const several = (seeds: string) =>
        config(PRIMARY, { mongoOptions: { servers: 'several', seeds } });
      const healthy = await connect(several(`localhost:${SECONDARY}`));
      expect(await healthy.getConnectionNote()).toBe('All 2 servers answer.');
      const partial = await connect(several(`localhost:${DEAD}`));
      expect(await partial.getConnectionNote()).toBe(`No answer from localhost:${DEAD}.`);
    }
  );

  it.runIf(isFullLab)(
    'reports a refused port at once instead of after the selection timeout',
    async () => {
      const started = Date.now();
      expect(await failure(config(DEAD, { connectTimeoutSec: 30 }))).toMatchObject({
        code: 'ECONNREFUSED',
        message: expect.stringContaining(`localhost:${DEAD}`)
      });
      expect(Date.now() - started).toBeLessThan(5_000);
    }
  );

  it.runIf(isFullLab)('names every server it tried, and a wrong set name, at once', async () => {
    const started = Date.now();
    const wrongSet = (port: number, more: object = {}) =>
      config(port, { mongoOptions: { uriOptions: 'replicaSet=nope', ...more } });
    expect(await failure(wrongSet(PRIMARY))).toMatchObject({
      code: 'MONGO_REPLICA_SET',
      step: 'connect',
      message: expect.stringMatching(
        /^localhost:\d+: it is in the replica set "\w+", not in "nope"$/
      )
    });
    expect((await failure(wrongSet(STANDALONE))).message).toContain('it is not in a replica set');
    const both = await failure(
      wrongSet(PRIMARY, { servers: 'several', seeds: `localhost:${DEAD}` })
    );
    expect(both.message).toContain('not in "nope"');
    expect(both.message).toMatch(new RegExp(`localhost:${DEAD}: .*ECONNREFUSED`));
    expect(Date.now() - started).toBeLessThan(9_000);
  });

  it.runIf(isFullLab)('checks the server certificate as the TLS mode says', async () => {
    const withTls = (sslConfig: ConnectionConfig['sslConfig']) => config(STANDALONE, { sslConfig });
    await connect(withTls({ mode: 'require' }));
    await connect(withTls({ mode: 'verify-ca', caCertPath: keyFile('ca.pem') }));
    // The lab's certificate is for db.example.test, not for localhost.
    expect(await failure(withTls(verified))).toMatchObject({
      code: 'ERR_TLS_CERT_ALTNAME_INVALID'
    });
    expect((await failure(withTls({ mode: 'verify-ca' }))).code).toMatch(/CERT|ISSUER/);
  });

  it.runIf(isFullLab)('signs in with an X.509 certificate instead of a password', async () => {
    const adapter = await connect(
      config(STANDALONE, {
        user: '',
        mongoOptions: { authMechanism: 'MONGODB-X509' },
        sslConfig: {
          mode: 'verify-ca',
          caCertPath: keyFile('ca.pem'),
          clientCertPath: keyFile('server.pem')
        }
      }),
      ''
    );
    // The certificate's user has rights on `lab` alone.
    expect(await adapter.getDatabases()).not.toContain(DATABASE);
  });

  describe.runIf(isFullLab)('through a tunnel', () => {
    let folder: string;
    const servers: net.Server[] = [];

    /** A socket that leads to `port` of the lab, as the SSH and Kubernetes tunnels make one. */
    async function tunnelTo(port: number): Promise<string> {
      const socketPath = path.join(folder, `${port}.sock`);
      const server = net.createServer(client => {
        const upstream = net.connect(port, '127.0.0.1');
        client.pipe(upstream).pipe(client);
        client.on('error', () => upstream.destroy());
        upstream.on('error', () => client.destroy());
      });
      servers.push(server);
      await new Promise<void>(resolve => server.listen(socketPath, resolve));
      return socketPath;
    }

    beforeAll(() => {
      folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mongo-tunnel-'));
    });

    afterAll(() => {
      for (const server of servers) server.close();
      fs.rmSync(folder, { recursive: true, force: true });
    });

    it('checks the certificate against the real host', async () => {
      const tunnelSocketPath = await tunnelTo(STANDALONE);
      const through = (host: string) =>
        config(STANDALONE, { host, tunnelSocketPath, sslConfig: verified });
      const adapter = await connect(through(TLS_NAME));
      expect(await adapter.getDatabases()).toContain(DATABASE);
      expect((await failure(through('other.example.test'))).code).toBe(
        'ERR_TLS_CERT_ALTNAME_INVALID'
      );
      expect((await failure(through('10.0.0.5'))).code).toBe('ERR_TLS_CERT_ALTNAME_INVALID');
    });

    it('stays on the one member it leads to', async () => {
      const adapter = await connect(
        config(SECONDARY, {
          host: 'mongo.internal',
          tunnelSocketPath: await tunnelTo(SECONDARY),
          mongoOptions: { uriOptions: 'replicaSet=rs0' }
        })
      );
      expect(await adapter.getVersion()).toMatch(/secondary/);
    });
  });

  describe.runIf(isFullLab)('through a DNS name (SRV)', () => {
    const systemServers = dns.getServers();
    let stop: () => Promise<void>;

    /** `*.example.test` is this machine; the driver looks the SRV and TXT records up itself. */
    const resolvingLocally = () =>
      new MongoAdapter(
        (uri, options) =>
          new MongoClient(uri, {
            ...options,
            lookup: (_host, lookupOptions, callback) =>
              typeof lookupOptions === 'object' && lookupOptions.all
                ? callback(null, [{ address: '127.0.0.1', family: 4 }])
                : callback(null, '127.0.0.1', 4)
          })
      );

    beforeAll(async () => {
      const server = await startSrvDns({
        srv: {
          'solo.example.test': [{ host: TLS_NAME, port: STANDALONE }],
          'evil.example.test': [{ host: 'db.elsewhere.test', port: STANDALONE }]
        },
        txt: { 'solo.example.test': 'authSource=admin' }
      });
      stop = server.close;
      dns.setServers([server.address]);
    });

    afterAll(async () => {
      dns.setServers(systemServers);
      await stop();
    });

    it('finds the servers of a pasted mongodb+srv:// URI and checks their certificate', async () => {
      const pasted = parseMongoUri(`mongodb+srv://root:x@solo.example.test/${DATABASE}`);
      const adapter = await connect(
        config(0, { ...pasted, port: 0, dialect: 'mongodb', sslConfig: verified }),
        PASSWORD,
        resolvingLocally()
      );
      expect(await adapter.getDatabases()).toContain(DATABASE);
      expect(await adapter.getConnectionNote()).toBeDefined();
    });

    it('names the lookup when the record is missing or points outside its domain', async () => {
      const srv = (host: string) => config(0, { host, mongoOptions: { servers: 'srv' } });
      expect((await failure(srv('nowhere.example.test'))).message).toMatch(/^querySrv ENOTFOUND/);
      expect(await failure(srv('evil.example.test'))).toMatchObject({
        code: 'MONGO_LOOKUP',
        step: 'resolve'
      });
    });
  });
});
