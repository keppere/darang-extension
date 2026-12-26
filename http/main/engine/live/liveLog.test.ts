import { expect, it, vi } from 'vitest';
import { LIVE_LIMITS } from '@ext/http/shared/live.types';
import { LiveLog } from './liveLog';

const message = (text: string) =>
  ({ from: 'server', kind: 'text', text, size: text.length }) as const;

it('gives its entries a page at a time, and says that there are new ones', () => {
  const onChange = vi.fn();
  const log = new LiveLog(onChange);
  for (let count = 1; count <= 250; count += 1) log.add(message(`m${count}`));
  expect(onChange).toHaveBeenCalledTimes(250);
  const first = log.read(0);
  expect(first).toMatchObject({ firstId: 1, nextId: 251 });
  expect(first.entries).toHaveLength(200);
  expect(log.read(201).entries.map(({ preview }) => preview)[0]).toBe('m201');
  expect(log.read(9999).entries).toEqual([]);
});

it('lets the oldest go when there are too many, or too much text', () => {
  const few = new LiveLog(() => {}, { entries: 3, characters: 1000 });
  for (const text of ['a', 'b', 'c', 'd']) few.add(message(text));
  expect(few.read(0)).toMatchObject({ firstId: 2, nextId: 5 });
  expect(few.read(0).entries.map(({ preview }) => preview)).toEqual(['b', 'c', 'd']);
  expect(few.readText(1)).toBeUndefined();

  const short = new LiveLog(() => {}, { entries: 100, characters: 10 });
  for (const text of ['aaaa', 'bbbb', 'cccc']) short.add(message(text));
  expect(short.read(0).entries.map(({ preview }) => preview)).toEqual(['bbbb', 'cccc']);
});

it('counts the names and ids of events too, and keeps them short', () => {
  const log = new LiveLog(() => {}, { entries: 100, characters: 1200 });
  const event = { ...message('x'), event: 'e'.repeat(9000), eventId: 'i'.repeat(9000) };
  log.add(event);
  expect(log.size).toBe(1001);
  log.add(event);
  expect(log.read(0).entries).toHaveLength(1);
  expect(log.size).toBe(1001);
  expect(log.read(0).entries[0].eventId).toHaveLength(500);
});

it('keeps the start of a long text, and shows a shorter one', () => {
  const log = new LiveLog(() => {});
  log.add(message('x'.repeat(LIVE_LIMITS.text + 1)));
  log.add(message('y'.repeat(LIVE_LIMITS.preview + 1)));
  const [long, middle] = log.read(0).entries;
  expect(long).toMatchObject({ hasMore: true, size: LIVE_LIMITS.text + 1 });
  expect(long.preview).toHaveLength(LIVE_LIMITS.preview);
  expect(middle.hasMore).toBe(true);
  expect(log.readText(1)).toEqual({ text: 'x'.repeat(LIVE_LIMITS.text), isCut: true });
  expect(log.readText(2)).toEqual({ text: 'y'.repeat(LIVE_LIMITS.preview + 1), isCut: false });
});
