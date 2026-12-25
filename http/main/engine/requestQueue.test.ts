import { describe, expect, it } from 'vitest';
import { RequestQueue } from './requestQueue';

const { signal } = new AbortController();

describe('RequestQueue', () => {
  it('limits each origin and the total, and lets others pass one that waits', async () => {
    const queue = new RequestQueue(3, 2);
    const started: string[] = [];
    const enter = (name: string, origin: string) =>
      queue.enter(origin, signal).then(leave => {
        started.push(name);
        return leave;
      });
    const first = enter('a1', 'a');
    void enter('a2', 'a');
    void enter('a3', 'a');
    const other = enter('b1', 'b');
    void enter('c1', 'c');
    await other;
    expect(started).toEqual(['a1', 'a2', 'b1']);

    const leaveB = await other;
    leaveB();
    leaveB();
    await expect.poll(() => started).toEqual(['a1', 'a2', 'b1', 'c1']);
    (await first)();
    await expect.poll(() => started).toEqual(['a1', 'a2', 'b1', 'c1', 'a3']);
  });

  it('forgets one that is aborted while it waits', async () => {
    const queue = new RequestQueue(1, 1);
    const leave = await queue.enter('a', signal);
    const controller = new AbortController();
    const waiting = queue.enter('a', controller.signal);
    controller.abort(new Error('stop'));
    await expect(waiting).rejects.toThrow('stop');
    leave();
    await expect(queue.enter('a', signal)).resolves.toBeTypeOf('function');
  });
});
