import { expect, it } from 'vitest';
import { EventStreamReader } from './eventStream';

const read = (text: string, step = text.length, maxData = 1000) => {
  const reader = new EventStreamReader(maxData);
  const bytes = Buffer.from(text);
  const events = [];
  for (let at = 0; at < bytes.length; at += step) {
    events.push(...reader.read(bytes.subarray(at, at + step)));
  }
  return { events, reader };
};
const plain = { event: 'message', isCut: false, lastEventId: '' };

it.each(['\n', '\r', '\r\n'])('reads events whose lines end with %j, however they are cut', end => {
  const text = [
    '\uFEFF: a comment',
    'data: first é',
    'data:second',
    'data:  third',
    '',
    'event: price',
    'id: 7',
    'retry: 3000',
    'data',
    '',
    'event: nothing in it',
    '',
    'data: {"a":1}',
    '',
    'data: not ended'
  ].join(end);
  for (const step of [1, 2, 3, 1000]) {
    const { events, reader } = read(text, step);
    expect(events).toEqual([
      { ...plain, data: 'first é\nsecond\n third' },
      { ...plain, event: 'price', data: '', lastEventId: '7' },
      { ...plain, data: '{"a":1}', lastEventId: '7' }
    ]);
    expect(reader.retry).toBe(3000);
  }
});

it('keeps the start of an event that is too long, and goes on after it', () => {
  const { events } = read(`data: ${'a'.repeat(30)}\ndata: ${'b'.repeat(30)}\n\ndata: c\n\n`, 9, 40);
  expect(events).toEqual([
    { ...plain, isCut: true, data: `${'a'.repeat(30)}\n${'b'.repeat(9)}` },
    { ...plain, data: 'c' }
  ]);
});

it('marks only the event that was cut', () => {
  const { events } = read(`: ${'p'.repeat(1024 * 1024)}\ndata: hello\n\n`, 100_000);
  expect(events).toEqual([{ ...plain, data: 'hello' }]);
  expect(read(`data: ${'a'.repeat(39)}\ndata:\n\n`, 9, 40).events[0].isCut).toBe(true);
});

it('does not grow with a line that never ends', () => {
  const reader = new EventStreamReader(100);
  const chunk = Buffer.alloc(512 * 1024, 'x');
  expect([...reader.read(Buffer.from('data: '))]).toEqual([]);
  for (let count = 0; count < 8; count += 1) expect([...reader.read(chunk)]).toEqual([]);
  expect([...reader.read(Buffer.from('\n\ndata: next\n\n'))]).toEqual([
    { ...plain, isCut: true, data: 'x'.repeat(100) },
    { ...plain, data: 'next' }
  ]);
});
