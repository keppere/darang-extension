import { expect, it } from 'vitest';
import { holdsKnownToken, maskKnownTokens } from './credentialNames';

const run = 'Ab1'.repeat(12);

it.each([`ghp_${run}`, `ASIA${run}`, `sk-${run}`, `eyJ${run}.eyJ${run}.${run}_x`])(
  'knows and masks all of the token %s',
  token => {
    expect(holdsKnownToken(`token: ${token},`)).toBe(true);
    expect(maskKnownTokens(`token: ${token}, next`)).toBe('token: ••••, next');
  }
);

it.each(['sk-button-primary', 'task_with_a_long_name_in_it', 'eyJust.eyJust', 'ghp_short'])(
  'leaves %s alone',
  text => {
    expect(holdsKnownToken(text)).toBe(false);
    expect(maskKnownTokens(text)).toBe(text);
  }
);

it('is done with a long hostile text at once', () => {
  const started = performance.now();
  for (const part of ['eyJ-', 'eyJ_eyJ.', 'sk-', 'ghp_-']) {
    holdsKnownToken(part.repeat(100_000));
    maskKnownTokens(part.repeat(100_000));
  }
  expect(performance.now() - started).toBeLessThan(1000);
});
