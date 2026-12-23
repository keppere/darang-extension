import { describe, expect, it } from 'vitest';
import { isLastingRefusal } from './kubeErrorText';

describe('isLastingRefusal', () => {
  it('is true for a 403 as main words it, and false for failures that may pass', () => {
    expect(isLastingRefusal('Not allowed (403): secrets is forbidden')).toBe(true);
    expect(isLastingRefusal('The connection to the cluster was cut.')).toBe(false);
    expect(isLastingRefusal('The cluster did not answer in time. Check your network or VPN.')).toBe(
      false
    );
  });
});
