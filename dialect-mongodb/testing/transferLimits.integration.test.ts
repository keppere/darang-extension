import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  connectToLab,
  isFullLab,
  isLabUp,
  LAB_DATABASE as database,
  labClient,
  TOPOLOGIES
} from '@ext/dialect-mongodb/worker/testing/mongoLab';
import { UNKNOWN_WRITE } from '@ext/dialect-mongodb/worker/mongoWriteErrors';
import { startLossyProxy } from '@ext/dialect-mongodb/worker/testing/lossyProxy';
import { liveMemory, runMongoJob, type JobRunOptions } from './transferLab';

const PREFIX = `m12_limits_${process.pid}`;

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'mongo-limits-'));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

describe.runIf(isLabUp).each(TOPOLOGIES)('a connection lost on a %s', (_name, port) => {
  const rules = [
    ['report', 'insert'],
    ['skip', 'insert'],
    ['replace', 'update']
  ] as const;
  const losses = rules.flatMap(([existingIds, command]) =>
    (['before', 'after'] as const).map(loss => ({ existingIds, command, loss }))
  );

  it.each(losses)(
    'leaves the batch under way unconfirmed and ends the import: $existingIds, $loss the server had it',
    async ({ existingIds, command, loss }) => {
      const collection = `${PREFIX}_lost_${existingIds}_${loss}`;
      const filePath = join(folder, `${port}_${existingIds}_${loss}.txt`);
      const lines = Array.from({ length: 5_000 }, (_, n) => `{"_id":${n}}\n`);
      await writeFile(filePath, lines.join(''));
      const proxy = await startLossyProxy(port);
      const adapter = await connectToLab(proxy.port);
      const client = await labClient(port);
      let batches = 0;
      try {
        const result = await runMongoJob(
          adapter,
          'mongo.import',
          {
            database,
            collection,
            filePath,
            layout: { kind: 'lines' },
            existingIds,
            isNewCollection: true
          },
          {
            afterOp: op => {
              if (op === 'mongo.importBatch' && ++batches === 1)
                proxy.loseNext(command, loss, true);
            }
          }
        );
        expect(result).toMatchObject({
          outcome: 'failed',
          written: 1_000,
          rejected: 0,
          unconfirmed: 1_000,
          unconfirmedLines: { from: 1_001, to: 2_000 },
          message: expect.stringContaining(UNKNOWN_WRITE)
        });
        // Nothing after the lost batch was sent, and the lost one was not sent again.
        const count = () => client.db(database).collection(collection).countDocuments();
        await expect.poll(count).toBe(loss === 'before' ? 1_000 : 2_000);
      } finally {
        await adapter.disconnect();
        await proxy.close();
        await client.db(database).dropCollection(collection);
        await client.close();
      }
    },
    60_000
  );
});

describe.runIf(isFullLab)('a collection of 200,000 documents', () => {
  const documents = 200_000;
  const [original, copy] = [`${PREFIX}_large`, `${PREFIX}_large_copy`];
  let client: MongoClient;

  /** How many megabytes more than at the start were ever in use, looked at after every 20 answers. */
  async function growth(run: (options: JobRunOptions) => Promise<unknown>): Promise<number> {
    const samples: number[] = [];
    let ops = 0;
    const afterOp = () => {
      if (ops++ % 20 === 0) samples.push(liveMemory());
    };
    await run({ afterOp });
    expect(samples.length).toBeGreaterThan(8);
    return (Math.max(...samples) - samples[0]) / 1024 / 1024;
  }

  beforeAll(async () => {
    client = await labClient(27117);
    for (let at = 0; at < documents; at += 10_000) {
      const batch = Array.from({ length: 10_000 }, (_, n) => ({ n: at + n, x: 'x'.repeat(100) }));
      await client.db(database).collection(original).insertMany(batch);
    }
  }, 120_000);
  afterAll(async () => {
    await client.db(database).dropCollection(original);
    await client.db(database).dropCollection(copy);
    await client.close();
  });

  it('goes out and in again with memory that does not grow with the file', async () => {
    const adapter = await connectToLab(27117);
    const filePath = join(folder, 'large.txt');
    try {
      const exportGrowth = await growth(async options => {
        const result = await runMongoJob(
          adapter,
          'mongo.export',
          {
            database,
            collection: original,
            source: { kind: 'find' },
            format: { kind: 'lines', isRelaxed: false },
            filePath
          },
          options
        );
        expect(result).toMatchObject({ outcome: 'finished', documents });
      });
      const importGrowth = await growth(async options => {
        const result = await runMongoJob(
          adapter,
          'mongo.import',
          {
            database,
            collection: copy,
            filePath,
            layout: { kind: 'lines' },
            existingIds: 'report',
            isNewCollection: true
          },
          options
        );
        expect(result).toMatchObject({ outcome: 'finished', written: documents });
      });
      const fileSize = (await stat(filePath)).size / 1024 / 1024;
      expect(fileSize).toBeGreaterThan(30);
      expect(Math.max(exportGrowth, importGrowth)).toBeLessThan(fileSize / 3);
      expect(await client.db(database).collection(copy).countDocuments()).toBe(documents);
    } finally {
      await adapter.disconnect();
    }
  }, 180_000);
});
