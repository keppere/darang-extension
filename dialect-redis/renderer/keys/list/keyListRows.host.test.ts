import { describe, expect, it } from 'vitest';
import { emptyDraft } from '../detail/redisKeyDraft';
import { NAME_COLUMNS, contentColumns, sortedOrder } from './keyColumns';
import { keyOf, rowOf } from './keyList.fixtures';
import { columnsOf, footerText, gridRows, keyTone, localOrder, withDrafts } from './keyListRows';
import { LIST_START, initialKeyList, type RedisKeyListState } from './redisKeyListReducer';

const column = (name: string) => {
  const found = [...NAME_COLUMNS].find(c => c.name === name);
  if (!found) throw new Error(`no column ${name}`);
  return found;
};

describe('the key table rows', () => {
  it('has the value right after the key, and shows what the server refuses as a dash', () => {
    const [row] = gridRows(
      [
        rowOf('cart:1', {
          type: 'ReJSON-RL',
          length: '12017',
          memoryBytes: null,
          idleSeconds: '7300'
        })
      ],
      NAME_COLUMNS
    );
    expect(Object.keys(row).slice(1, 3)).toEqual(['Key', 'Value']);
    expect(row).toMatchObject({
      Key: 'cart:1',
      Value: 'beans',
      Type: 'json',
      Length: '12,017',
      Memory: '–',
      'Expires in': 'no expiry',
      Idle: '2h'
    });
  });

  it('warns for a key that goes within the hour', () => {
    expect(keyTone('42 s', 'Expires in')).toBe('warning');
    expect(keyTone('59m 3s', 'Expires in')).toBe('warning');
    expect(keyTone('1h', 'Expires in')).toBe('neutral');
    expect(keyTone('2d 1h', 'Expires in')).toBe('neutral');
    expect(keyTone('no expiry', 'Expires in')).toBe('muted');
  });

  it('sorts numbers as numbers, and keys without a value last in both directions', () => {
    const rows = [
      rowOf('a', { memoryBytes: '900' }),
      rowOf('b', { memoryBytes: null }),
      rowOf('c', { memoryBytes: '1200' })
    ];
    const values = rows.map(column('Memory').sortValue);
    expect(sortedOrder(values, 'ASC')).toEqual([0, 2, 1]);
    expect(sortedOrder(values, 'DESC')).toEqual([2, 0, 1]);
  });

  it('sorts by the moment a key goes, whenever it was read, and no expiry after every time', () => {
    const rows = [
      rowOf('later', { ttlMs: '5000' }, 10_000),
      rowOf('never', { ttlMs: '-1' }, 0),
      rowOf('sooner', { ttlMs: '9000' }, 1000)
    ];
    expect(sortedOrder(rows.map(column('Expires in').sortValue), 'ASC')).toEqual([2, 0, 1]);
  });

  it('gives the columns of an index, a name that is taken made distinct', () => {
    const columns = contentColumns(['roast', 'Memory']);
    expect(columns.map(({ name }) => name)).toEqual([
      'Key',
      'roast',
      'Memory (field)',
      'Memory',
      'Expires in'
    ]);
    // An index sorts by its fields only.
    expect(columns.map(({ serverSort }) => serverSort?.by)).toEqual([
      undefined,
      'field',
      'field',
      undefined,
      undefined
    ]);
    const row = { ...rowOf('menu:1'), fields: { roast: 'dark', Memory: '3' } };
    expect(columns.slice(1, 3).map(c => c.text(row))).toEqual(['dark', '3']);
  });

  it('orders the rows only for a local sort', () => {
    const rows = [rowOf('b'), rowOf('a')];
    const search = { mode: 'name', text: '', type: '' } as const;
    const order = (type: 'local' | 'database') =>
      localOrder(
        { rows, shown: { search, sort: { column: 'Key', direction: 'ASC', type } } },
        columnsOf(search)
      );
    expect(order('local')).toEqual([1, 0]);
    expect(order('database')).toBeUndefined();
  });

  it('shows unsaved changes in the row of their key and marks those cells', () => {
    const key = keyOf('cart:1');
    const record = {
      target: { connectionId: 'c1', database: 0, key },
      draft: { ...emptyDraft('string'), name: 'cart:2', expiry: '30m' },
      preview: 'two\nlines'
    };
    const rows = gridRows([rowOf('cart:1'), rowOf('cart:9')], NAME_COLUMNS);
    const { rows: shown, edits } = withDrafts(rows, NAME_COLUMNS, new Map([[key.bytes, record]]));
    expect(shown[0]).toMatchObject({ Key: 'cart:2', Value: 'two lines', 'Expires in': '30m' });
    expect(shown[1]).toBe(rows[1]);
    expect(edits.map(({ field }) => field)).toEqual(['Key', 'Value', 'Expires in']);
  });
});

describe('the footer', () => {
  const state = (over: Partial<RedisKeyListState>, text = ''): RedisKeyListState => {
    const query = { search: { mode: 'name' as const, text, type: '' }, sort: null };
    const rows = Array.from({ length: 200 }, (_, i) => rowOf(`k${i}`));
    return { ...initialKeyList(query), rows, ...over };
  };

  it('says how many keys there are, and only what it knows', () => {
    expect(footerText(state({ databaseSize: 12_017 }))).toBe('200 of 12,017 keys');
    expect(footerText(state({ databaseSize: 12_017 }, 'cart'))).toBe('200+ keys');
    expect(footerText(state({ total: 340 }, 'cart'))).toBe('200 of 340 keys');
    const isComplete = { position: { ...LIST_START, isComplete: true } };
    expect(footerText(state({ databaseSize: 12_017, ...isComplete }))).toBe('200 keys');
    expect(footerText(state({ rows: [rowOf('a')], ...isComplete }))).toBe('1 key');
    expect(footerText(state({ sortProgress: 5000 }))).toBe('Reading 5,000 keys to sort them…');
  });
});
