import { expect, it } from 'vitest';
import { oneAtATime } from './oneAtATime';

it('starts an action when the one before it ended, also with an error', async () => {
  const steps: string[] = [];
  const first = Promise.withResolvers<void>();
  const failing = oneAtATime(async () => {
    steps.push('first');
    await first.promise;
    throw new Error('refused');
  });
  const second = oneAtATime(async () => steps.push('second'));
  await Promise.resolve();
  expect(steps).toEqual(['first']);
  first.resolve();
  await expect(failing).rejects.toThrow('refused');
  await second;
  expect(steps).toEqual(['first', 'second']);
});
