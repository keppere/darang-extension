import { describe, expect, it } from 'vitest';
import {
  flatMap,
  pendingPageCommand,
  readAutoclaim,
  readClaimedIds,
  readNewestId,
  readPendingEntries,
  readPendingSummary,
  readStreamConsumers,
  readStreamGroups,
  readStreamInfo,
  readTailEntries,
  streamActionCommand
} from './redisStreamCommands';
import { REDIS_STREAM_TAIL_VALUE_BYTES } from '@ext/dialect-redis/shared/redisStreams';

const b64 = (value: string) => Buffer.from(value).toString('base64');
const buf = (value: string) => Buffer.from(value);
const key = buf('orders');
const words = (args: (string | Buffer)[]) => args.map(arg => arg.toString());

describe('streamActionCommand', () => {
  it('builds XACK and claims with JUSTID, names as exact bytes', () => {
    expect(
      words(streamActionCommand(key, { kind: 'ack', group: b64('g'), ids: ['1-0', '2-0'] }))
    ).toEqual(['XACK', 'orders', 'g', '1-0', '2-0']);
    const claim = streamActionCommand(key, {
      kind: 'claim',
      group: b64('g'),
      consumer: Buffer.from([0xff]).toString('base64'),
      minIdleMs: 60_000,
      ids: ['3-0']
    });
    expect(claim[3]).toEqual(Buffer.from([0xff]));
    expect(words(claim).filter((_, i) => i !== 3)).toEqual([
      'XCLAIM',
      'orders',
      'g',
      '60000',
      '3-0',
      'JUSTID'
    ]);
    expect(
      words(
        streamActionCommand(key, {
          kind: 'autoclaim',
          group: b64('g'),
          consumer: b64('bob'),
          minIdleMs: 0,
          start: '0-0',
          count: 25
        })
      )
    ).toEqual(['XAUTOCLAIM', 'orders', 'g', 'bob', '0', '0-0', 'COUNT', '25', 'JUSTID']);
  });

  it('builds the XGROUP subcommands', () => {
    expect(
      words(
        streamActionCommand(key, { kind: 'groupCreate', group: b64('g'), id: '$', mkstream: true })
      )
    ).toEqual(['XGROUP', 'CREATE', 'orders', 'g', '$', 'MKSTREAM']);
    expect(
      words(
        streamActionCommand(key, { kind: 'groupCreate', group: b64('g'), id: '0', mkstream: false })
      )
    ).toEqual(['XGROUP', 'CREATE', 'orders', 'g', '0']);
    expect(words(streamActionCommand(key, { kind: 'groupDestroy', group: b64('g') }))).toEqual([
      'XGROUP',
      'DESTROY',
      'orders',
      'g'
    ]);
    expect(
      words(streamActionCommand(key, { kind: 'groupSetId', group: b64('g'), id: '5-1' }))
    ).toEqual(['XGROUP', 'SETID', 'orders', 'g', '5-1']);
    expect(
      words(
        streamActionCommand(key, { kind: 'consumerDelete', group: b64('g'), consumer: b64('c') })
      )
    ).toEqual(['XGROUP', 'DELCONSUMER', 'orders', 'g', 'c']);
  });

  it('builds exact and approximate XTRIM', () => {
    expect(
      words(
        streamActionCommand(key, {
          kind: 'trim',
          strategy: 'maxlen',
          threshold: '100',
          approximate: true
        })
      )
    ).toEqual(['XTRIM', 'orders', 'MAXLEN', '~', '100']);
    expect(
      words(
        streamActionCommand(key, {
          kind: 'trim',
          strategy: 'minid',
          threshold: '9-0',
          approximate: false
        })
      )
    ).toEqual(['XTRIM', 'orders', 'MINID', '9-0']);
  });
});

describe('pendingPageCommand', () => {
  it('reads from the start, or after an id (exclusive), with IDLE and a consumer when given', () => {
    expect(words(pendingPageCommand(key, b64('g'), { count: 50 }))).toEqual([
      'XPENDING',
      'orders',
      'g',
      '-',
      '+',
      '50'
    ]);
    expect(
      words(
        pendingPageCommand(key, b64('g'), {
          count: 10,
          after: '7-2',
          consumer: b64('al'),
          minIdleMs: 500
        })
      )
    ).toEqual(['XPENDING', 'orders', 'g', 'IDLE', '500', '(7-2', '+', '10', 'al']);
    expect(words(pendingPageCommand(key, b64('g'), { count: 10, minIdleMs: 0 }))).not.toContain(
      'IDLE'
    );
  });
});

describe('stream reply readers', () => {
  it('reads XINFO STREAM from a flat map, with 7.0 fields null when absent and ids exact', () => {
    const info = readStreamInfo([
      buf('length'),
      '2',
      buf('radix-tree-keys'),
      '1',
      buf('groups'),
      '1',
      buf('last-generated-id'),
      buf('18446744073709551615-0'),
      buf('first-entry'),
      [buf('1-0'), [buf('a'), buf('1')]],
      buf('last-entry'),
      [buf('18446744073709551615-0'), [buf('b'), buf('2')]]
    ]);
    expect(info).toEqual({
      length: '2',
      groups: '1',
      lastGeneratedId: '18446744073709551615-0',
      firstEntryId: '1-0',
      lastEntryId: '18446744073709551615-0',
      maxDeletedEntryId: null,
      entriesAdded: null,
      radixTreeKeys: '1'
    });
    expect(
      readStreamInfo([
        'length',
        '0',
        'groups',
        '0',
        'last-generated-id',
        '0-0',
        'first-entry',
        null,
        'last-entry',
        null
      ])
    ).toMatchObject({ firstEntryId: null, lastEntryId: null });
  });

  it('reads groups and consumers', () => {
    expect(
      readStreamGroups([
        [
          buf('name'),
          buf('g'),
          buf('consumers'),
          '2',
          buf('pending'),
          '5',
          buf('last-delivered-id'),
          buf('9-0'),
          buf('entries-read'),
          '9',
          buf('lag'),
          null
        ]
      ])
    ).toEqual([
      {
        name: { bytes: b64('g'), display: 'g', isUtf8: true },
        consumers: '2',
        pending: '5',
        lastDeliveredId: '9-0',
        entriesRead: '9',
        lag: null
      }
    ]);
    expect(
      readStreamConsumers([[buf('name'), buf('al'), buf('pending'), '1', buf('idle'), '42']])
    ).toEqual([
      {
        name: { bytes: b64('al'), display: 'al', isUtf8: true },
        pending: '1',
        idleMs: '42',
        inactiveMs: null
      }
    ]);
  });

  it('reads the pending summary, empty or not, and the extended rows', () => {
    expect(readPendingSummary(['0', null, null, null])).toEqual({
      total: '0',
      minId: null,
      maxId: null,
      consumers: []
    });
    expect(
      readPendingSummary(['3', buf('1-0'), buf('3-0'), [[buf('al'), buf('3')]]])
    ).toMatchObject({
      total: '3',
      minId: '1-0',
      maxId: '3-0',
      consumers: [{ name: { display: 'al' }, pending: '3' }]
    });
    expect(readPendingEntries([[buf('1-0'), buf('al'), '1200', '2']])).toEqual([
      {
        id: '1-0',
        consumer: { bytes: b64('al'), display: 'al', isUtf8: true },
        idleMs: '1200',
        deliveries: '2'
      }
    ]);
  });

  it('reads claims, auto-claims (with or without the deleted list) and the newest id', () => {
    expect(readClaimedIds([buf('1-0'), buf('2-0')])).toEqual(['1-0', '2-0']);
    expect(readAutoclaim([buf('0-0'), [buf('4-0')], []])).toEqual({
      nextStart: '0-0',
      ids: ['4-0']
    });
    expect(readAutoclaim([buf('5-0'), []])).toEqual({ nextStart: '5-0', ids: [] });
    expect(readNewestId([[buf('7-3'), [buf('a'), buf('1')]]])).toBe('7-3');
    expect(readNewestId([])).toBe('0-0');
  });
});

describe('readTailEntries', () => {
  const entries = [
    [buf('1-0'), [buf('a'), buf('1')]],
    [buf('2-0'), [buf('b'), Buffer.from([0xff])]]
  ];

  it('reads RESP2 and RESP3 shapes alike, and nothing on a timeout', () => {
    const resp2 = readTailEntries([[buf('k'), entries]], 5);
    const resp3 = readTailEntries([buf('k'), entries], 5);
    expect(resp3).toEqual(resp2);
    expect(resp2.entries.map(e => e.id)).toEqual(['1-0', '2-0']);
    expect(resp2.entries[1]?.fields[0]?.value).toEqual({
      bytes: '/w==',
      display: '\\xff',
      isUtf8: false
    });
    expect(resp2.entries[0]?.receivedAt).toBe(5);
    expect(resp2.byteSizes).toHaveLength(2);
    expect(readTailEntries(null)).toEqual({ entries: [], byteSizes: [] });
  });

  it('cuts a long value for display and marks the entry', () => {
    const long = Buffer.alloc(REDIS_STREAM_TAIL_VALUE_BYTES + 10, 0x61);
    const {
      entries: [entry]
    } = readTailEntries([[buf('k'), [[buf('1-0'), [buf('f'), long]]]]]);
    expect(entry?.truncated).toBe(true);
    expect(Buffer.from(entry?.fields[0]?.value.bytes ?? '', 'base64')).toHaveLength(
      REDIS_STREAM_TAIL_VALUE_BYTES
    );
  });
});

describe('flatMap', () => {
  it('rejects a reply that is not a list', () => {
    expect(() => flatMap('OK', 'XINFO STREAM')).toThrow(
      'XINFO STREAM returned an unexpected reply.'
    );
  });
});
