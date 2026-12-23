import { describe, expect, it } from 'vitest';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import {
  addFormFor,
  deleteEditFor,
  describeEntry,
  editFormFor,
  editFromAddForm,
  editsFromEditForm,
  type RedisValueEntry
} from './redisEntryActions';
import {
  base64ToHex,
  bytesToInput,
  hexToBase64,
  inputModeFor,
  inputToBase64,
  redisBytesFromBase64,
  textToBase64,
  ttlMsToSecondsInput,
  ttlSecondsToMs
} from './redisEditBytes';

const b64 = (text: string) => Buffer.from(text).toString('base64');
const bytes = (text: string): RedisBytes => ({ bytes: b64(text), display: text, isUtf8: true });

describe('editFormFor and editsFromEditForm', () => {
  const hash: RedisValueEntry = { type: 'hash', field: bytes('f'), value: bytes('v') };

  it('a hash entry edits its field name and value', () => {
    expect(editFormFor(hash)?.fields.map(f => f.id)).toEqual(['field', 'value']);
    expect(editsFromEditForm(hash, { field: b64('f'), value: b64('w') })).toEqual([
      { kind: 'hash.set', field: b64('f'), value: b64('w'), expected: b64('v') }
    ]);
    expect(editsFromEditForm(hash, { field: b64('g'), value: b64('v') })).toEqual([
      { kind: 'hash.rename', field: b64('f'), newField: b64('g'), expected: b64('v') }
    ]);
    // Both changed: rename first, then set the value under the new name (still compared with the loaded value).
    expect(editsFromEditForm(hash, { field: b64('g'), value: b64('w') })).toEqual([
      { kind: 'hash.rename', field: b64('f'), newField: b64('g'), expected: b64('v') },
      { kind: 'hash.set', field: b64('g'), value: b64('w'), expected: b64('v') }
    ]);
    expect(editsFromEditForm(hash, { field: b64('f'), value: b64('v') })).toEqual([]);
  });

  it('a list element edits its value at its index', () => {
    const entry: RedisValueEntry = { type: 'list', index: '4', value: bytes('a') };
    expect(editsFromEditForm(entry, { value: b64('b') })).toEqual([
      { kind: 'list.set', index: '4', value: b64('b'), expected: b64('a') }
    ]);
    expect(editsFromEditForm(entry, { value: b64('a') })).toEqual([]);
  });

  it('a sorted-set member edits its score only', () => {
    const entry: RedisValueEntry = { type: 'zset', member: bytes('m'), score: '1' };
    const form = editFormFor(entry);
    expect(form?.fields[0]).toMatchObject({ id: 'member', readOnly: true });
    expect(editsFromEditForm(entry, { member: b64('m'), score: '2' })).toEqual([
      { kind: 'zset.set', member: b64('m'), score: '2', expected: '1' }
    ]);
  });

  it('set members and stream entries have no in-place edit', () => {
    expect(editFormFor({ type: 'set', member: bytes('m') })).toBeNull();
    expect(editFormFor({ type: 'stream', id: '1-0' })).toBeNull();
  });
});

describe('add and delete', () => {
  it('builds the add edit of each type', () => {
    expect(editFromAddForm('hash', { field: b64('f'), value: b64('v') })).toEqual({
      kind: 'hash.set',
      field: b64('f'),
      value: b64('v'),
      expected: null
    });
    expect(editFromAddForm('list', { value: b64('v'), side: 'head' })).toEqual({
      kind: 'list.push',
      side: 'head',
      values: [b64('v')]
    });
    expect(editFromAddForm('set', { member: b64('m') })).toEqual({
      kind: 'set.add',
      members: [b64('m')]
    });
    expect(editFromAddForm('zset', { member: b64('m'), score: '3' })).toEqual({
      kind: 'zset.set',
      member: b64('m'),
      score: '3',
      expected: null
    });
    expect(editFromAddForm('stream', { field: b64('f'), value: b64('v') })).toEqual({
      kind: 'stream.add',
      fields: [{ field: b64('f'), value: b64('v') }]
    });
    expect(addFormFor('list').fields.map(f => f.id)).toEqual(['value', 'side']);
  });

  it('builds the delete edit of each type, carrying what to compare', () => {
    expect(deleteEditFor({ type: 'hash', field: bytes('f'), value: bytes('v') })).toEqual({
      kind: 'hash.delete',
      field: b64('f'),
      expected: b64('v')
    });
    expect(deleteEditFor({ type: 'list', index: '2', value: bytes('v') })).toEqual({
      kind: 'list.remove',
      index: '2',
      expected: b64('v')
    });
    expect(deleteEditFor({ type: 'zset', member: bytes('m'), score: '1' })).toEqual({
      kind: 'zset.remove',
      member: b64('m'),
      expected: '1'
    });
    expect(deleteEditFor({ type: 'stream', id: '1-0' })).toEqual({
      kind: 'stream.delete',
      id: '1-0'
    });
    expect(describeEntry({ type: 'set', member: bytes('m') })).toBe('member "m"');
  });
});

describe('redisEditBytes', () => {
  it('converts text and hex both ways', () => {
    expect(textToBase64('héllo')).toBe(b64('héllo'));
    expect(hexToBase64('ff 00\n41')).toBe(Buffer.from([0xff, 0x00, 0x41]).toString('base64'));
    expect(hexToBase64('f')).toBeNull();
    expect(hexToBase64('zz')).toBeNull();
    expect(base64ToHex(Buffer.from([0xff, 0x00, 0x41]).toString('base64'))).toBe('ff 00 41');
  });

  it('opens binary values in hex so an untouched save writes the same bytes', () => {
    const binary: RedisBytes = {
      bytes: Buffer.from([0xff, 0xfe]).toString('base64'),
      display: '\\xff\\xfe',
      isUtf8: false
    };
    expect(inputModeFor(binary)).toBe('hex');
    expect(inputToBase64(bytesToInput(binary, 'hex'), 'hex')).toBe(binary.bytes);
    expect(inputModeFor(bytes('a'))).toBe('text');
    expect(inputToBase64(bytesToInput(bytes('a b'), 'text'), 'text')).toBe(b64('a b'));
  });

  it('reads TTLs in seconds', () => {
    expect(ttlSecondsToMs('60')).toBe('60000');
    expect(ttlSecondsToMs(' 1 ')).toBe('1000');
    expect(ttlSecondsToMs('0')).toBeNull();
    expect(ttlSecondsToMs('1.5')).toBeNull();
    expect(ttlSecondsToMs('-1')).toBeNull();
    expect(ttlMsToSecondsInput('1500')).toBe('2');
    expect(ttlMsToSecondsInput('-1')).toBe('');
  });

  it('shows a name the window made like the worker shows keys', () => {
    expect(redisBytesFromBase64(b64('user:1'))).toEqual({
      bytes: b64('user:1'),
      display: 'user:1',
      isUtf8: true
    });
    const raw = Buffer.from([0x61, 0xff, 0x22]).toString('base64');
    expect(redisBytesFromBase64(raw)).toEqual({ bytes: raw, display: 'a\\xff\\"', isUtf8: false });
  });
});
