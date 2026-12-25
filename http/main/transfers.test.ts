import { link, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '../shared/environment';
import type { HttpEnvironmentChange, NewSecrets } from '../shared/environmentSummary';
import type { StoreSecretsRequest } from '../shared/transfer/import.types';
import { startEngine } from './engine/testing/engineHarness';
import { createTransfers } from './transfers';

const SECRET = 'sk-live-4242';
const BOTH = ['apiToken', 'password'] as const;

const collectionFile = JSON.stringify({
  info: { name: 'Shop' },
  variable: [
    { key: 'apiToken', value: SECRET, type: 'secret' },
    { key: 'password', value: 'hunter2', type: 'secret' },
    { key: 'host', value: 'a.example' }
  ],
  item: [
    {
      name: 'List',
      request: { url: 'https://{{host}}/{{user}}', header: [{ key: 'X', value: '{{apiToken}}' }] }
    }
  ]
});

let engine: Awaited<ReturnType<typeof startEngine>>;
let transfers: ReturnType<typeof createTransfers>;
const saveEnvironment = vi.fn<(change: HttpEnvironmentChange) => Promise<{ id: string }>>();
const addSecrets = vi.fn<(secrets: NewSecrets) => Promise<string[]>>();
const copyText = vi.fn<(text: string) => void>();

beforeEach(async () => {
  engine = await startEngine();
  saveEnvironment.mockReset().mockResolvedValue({ id: 'env-new' });
  addSecrets.mockReset().mockImplementation(async ({ secrets }) => secrets.map(s => `${s.name}_2`));
  copyText.mockReset();
  const parsed = parseEnvironment({
    baseUrl: 'https://api.example.com',
    secrets: [{ id: 's1', name: 'apiToken', value: SECRET }],
    auth: { kind: 'bearer', token: '{{apiToken}}' }
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  transfers = createTransfers({
    engine,
    saveEnvironment,
    addSecrets,
    openEnvironment: async () => parsed.environment,
    copyText,
    captured: { valuesOf: () => new Map() }
  });
});
afterEach(() => engine.stop());

const store = (importId: string, request: Partial<StoreSecretsRequest>) =>
  transfers.store({
    importId,
    target: { kind: 'environment', environmentId: 'env-1' },
    includesSecrets: true,
    typedValues: {},
    reservedNames: [],
    ...request
  });

describe('storing the secrets of an import', () => {
  it('adds them to an environment, and the collection follows the names they were given', async () => {
    const { importId } = await transfers.read(collectionFile);
    const stored = await store(importId, { reservedNames: ['tenant'] });
    expect(addSecrets).toHaveBeenCalledWith({
      environmentId: 'env-1',
      secrets: [
        { name: 'apiToken', value: SECRET },
        { name: 'password', value: 'hunter2' }
      ],
      reservedNames: expect.arrayContaining(['host', 'user', 'tenant'])
    });
    expect(stored).toEqual({
      environmentId: 'env-1',
      secretCount: 2,
      names: BOTH.map(name => [name, `${name}_2`])
    });
    const taken = await engine.call('import-take', { importId, names: stored.names });
    expect(JSON.stringify(taken)).toContain('{{apiToken_2}}');
    expect(JSON.stringify(taken)).not.toContain(SECRET);
  });

  it('starts an environment from a server of an OpenAPI file, which follows the names too', async () => {
    const { importId, ...preview } = await transfers.read(
      [
        'openapi: 3.0.3',
        'info: { title: Shop API }',
        'servers:',
        '  - url: https://a.test',
        '    description: Test',
        '  - url: https://b.test/{token}/{version}',
        '    description: Live',
        '    variables:',
        '      token: { default: hunter2, enum: [hunter2] }',
        '      version: { default: v1, enum: [v1, v2] }',
        'paths:',
        '  /items:',
        '    get:',
        '      parameters:',
        '        - { name: X-Api-Key, in: header, example: hunter2 }'
      ].join('\n')
    );
    expect(preview).toMatchObject({
      kind: 'collection',
      name: 'Shop API',
      requestCount: 1,
      environments: [{ name: 'Test' }, { name: 'Live' }]
    });
    expect(JSON.stringify(preview)).not.toContain('hunter2');
    const target = { kind: 'new-environment' as const, name: 'Live', projects: [], serverIndex: 1 };
    await store(importId, { target });
    const [{ baseUrl, variables, secrets }] = saveEnvironment.mock.calls[0];
    expect(secrets).toHaveLength(1);
    expect(secrets?.[0]).toMatchObject({ value: 'hunter2' });
    expect(baseUrl).toBe(`https://b.test/{{${secrets?.[0].name}}}/{{version}}`);
    expect(variables).toMatchObject([{ name: 'version', value: 'v1' }]);
  });

  it('makes a new environment with them in one write', async () => {
    const { importId } = await transfers.read(collectionFile);
    const projects = [{ id: 'p1', name: 'Shop' }];
    const target = { kind: 'new-environment' as const, name: 'Shop dev', projects };
    const stored = await store(importId, { target, reservedNames: ['password'] });
    expect(saveEnvironment).toHaveBeenCalledTimes(1);
    expect(saveEnvironment.mock.calls[0][0]).toMatchObject({
      name: 'Shop dev',
      projects,
      secrets: [
        { name: 'apiToken', value: SECRET },
        { name: 'password_2', value: 'hunter2' }
      ]
    });
    expect(stored).toMatchObject({
      environmentId: 'env-new',
      secretCount: 2,
      names: [
        ['apiToken', 'apiToken'],
        ['password', 'password_2']
      ]
    });
  });

  it('imports an environment under its own names, also when two secrets have the same value', async () => {
    const values = [
      { key: 'baseUrl', value: 'https://a.example' },
      { key: 'one', value: SECRET, type: 'secret' },
      { key: 'two', value: SECRET, type: 'secret' },
      { key: 'three', value: '', type: 'secret' },
      { key: 'four', value: '', type: 'secret' }
    ];
    const { importId, secrets } = await transfers.read(JSON.stringify({ name: 'Dev', values }));
    expect(secrets.filter(({ hasValue }) => !hasValue)).toHaveLength(2);
    const target = { kind: 'new-environment' as const, name: 'Dev' };
    const stored = await store(importId, { target, typedValues: { three: 'typed' } });
    const [{ baseUrl, secrets: saved }] = saveEnvironment.mock.calls[0];
    expect(baseUrl).toBe('https://a.example');
    expect(saved.map(({ name, value }) => [name, value])).toEqual([
      ['one', SECRET],
      ['two', SECRET],
      ['three', 'typed']
    ]);
    expect(stored.secretCount).toBe(3);

    await store(importId, { target, includesSecrets: false });
    expect(saveEnvironment.mock.calls[1][0].secrets).toEqual([]);
  });

  it('names only the secrets of an environment it kept', async () => {
    const values = [
      { key: 'baseUrl', value: 'https://a.example', type: 'secret' },
      { key: 'one', value: SECRET, type: 'secret' }
    ];
    const { importId, secrets } = await transfers.read(JSON.stringify({ name: 'Dev', values }));
    expect(secrets).toEqual([{ name: 'one', hasValue: true }]);
    const target = { kind: 'new-environment' as const, name: 'Dev' };
    expect(await store(importId, { target })).toMatchObject({
      secretCount: 1,
      names: [['one', 'one']]
    });
  });

  it('refuses names that do not match the secrets', async () => {
    addSecrets.mockResolvedValue(['apiToken']);
    const { importId } = await transfers.read(collectionFile);
    await expect(store(importId, {})).rejects.toThrow('names');
  });

  it('keeps the name of a secret that is left out from meaning another one', async () => {
    const text = JSON.stringify({
      name: 'E',
      values: [{ key: 'gone', value: '', type: 'secret' }]
    });
    const { importId } = await transfers.read(text);
    expect(await store(importId, {})).toMatchObject({ secretCount: 0, names: [] });
    expect(addSecrets).not.toHaveBeenCalled();
  });

  it('says so when the import is gone', async () => {
    const { importId } = await transfers.read(collectionFile);
    await engine.call('import-forget', { importId });
    await expect(store(importId, {})).rejects.toThrow('Choose the file again');
    expect(addSecrets).not.toHaveBeenCalled();
  });

  it('keeps the last few imports only', async () => {
    const first = await transfers.read(collectionFile);
    const others = [1, 2, 3, 4].map(() => transfers.read(collectionFile));
    const last = (await Promise.all(others))[3];
    await expect(store(first.importId, {})).rejects.toThrow('Choose the file again');
    await expect(store(last.importId, {})).resolves.toBeDefined();
  });
});

describe('files', () => {
  let folder: string;
  beforeEach(async () => (folder = await mkdtemp(join(tmpdir(), 'darang-transfer-'))));
  afterEach(() => rm(folder, { recursive: true, force: true }));

  it('reads one, writes the collection, and reads that back the same', async () => {
    const source = join(folder, 'in.txt');
    await writeFile(source, `\uFEFF${collectionFile}`);
    const { importId } = await transfers.readFile(source);
    const taken = await engine.call('import-take', { importId, names: [] });
    if (taken.kind !== 'collection') throw new Error('not a collection');
    const path = join(folder, 'out.json');
    await engine.call('export-write', { content: taken.content, name: 'Shop', path });
    const again = await transfers.read(await readFile(path, 'utf8'));
    expect(again).toMatchObject({ name: 'Shop', requestCount: 1, variableCount: 1, secrets: [] });
  });

  it('refuses one that is too large, before it reads it', async () => {
    const source = join(folder, 'large.json');
    await writeFile(source, Buffer.alloc(21 * 1024 * 1024, 32));
    await expect(transfers.readFile(source)).rejects.toThrow('20 MB');
  });

  it('refuses what is no file', async () => {
    await expect(transfers.readFile(folder)).rejects.toThrow('not a file');
    if (process.platform !== 'win32') {
      await expect(transfers.readFile('/dev/null')).rejects.toThrow('not a file');
    }
  });

  it('puts an export in the place of the old file, whole or not at all', async () => {
    const content = JSON.stringify({
      type: 'http-collection',
      version: 1,
      variables: [],
      items: []
    });
    const path = join(folder, 'out.json');
    await writeFile(path, 'old');
    // Another name of the old file: it changes when that is written over.
    await link(path, join(folder, 'old.json'));
    await engine.call('export-write', { content, name: 'Shop', path });
    expect(await readFile(path, 'utf8')).toContain('Shop');
    expect(await readFile(join(folder, 'old.json'), 'utf8')).toBe('old');

    await mkdir(join(folder, 'taken'));
    const taken = { content, name: 'Shop', path: join(folder, 'taken') };
    await expect(engine.call('export-write', taken)).rejects.toThrow();
    expect((await readdir(folder)).sort()).toEqual(['old.json', 'out.json', 'taken']);
  });

  it('names where a credential is written out', async () => {
    const request = { method: 'GET', url: '', params: [], headers: [] };
    const auth = { kind: 'bearer', token: SECRET };
    const items = ['r', 's'].map(id => ({
      kind: 'request',
      id,
      name: 'List',
      request: { ...request, auth, headers: [{ id: 'h', name: 'X-Api-Key', value: SECRET }] }
    }));
    const content = JSON.stringify({
      type: 'http-collection',
      version: 1,
      variables: [],
      auth,
      items
    });
    const check = await engine.call('export-check', { content });
    expect(check).toEqual({
      notes: [],
      literalSecrets: ['The sign-in of the collection', 'List', 'List'],
      literalSecretCount: 3
    });
    await expect(engine.call('export-check', { content: '{}' })).rejects.toThrow('cannot be read');
  });
});

describe('a cURL command with values', () => {
  const request = { method: 'GET', url: '{{baseUrl}}/users', params: [], headers: [] };

  it('is copied with the sign-in of the environment, and does not come back', async () => {
    const answer = await transfers.copyCurl({
      environmentId: 'e',
      request,
      collectionVariables: []
    });
    expect(answer).toEqual({ ok: true, notes: [] });
    expect(copyText).toHaveBeenCalledWith(expect.stringContaining(`Bearer ${SECRET}`));
  });

  it('is copied with a warning when the secrets go to another address', async () => {
    const elsewhere = { ...request, url: 'https://elsewhere.test' };
    const answer = await transfers.copyCurl({
      environmentId: 'e',
      request: elsewhere,
      collectionVariables: []
    });
    expect(answer).toEqual({ ok: true, notes: [expect.stringContaining('elsewhere.test')] });
  });

  it('is not copied when a value is missing', async () => {
    const answer = await transfers.copyCurl({ request, collectionVariables: [] });
    expect(answer).toEqual({ ok: false, message: '{{baseUrl}} has no value.' });
    expect(copyText).not.toHaveBeenCalled();
  });
});
