import { describe, expect, it } from 'vitest';
import { kubeStatusTone } from './statusTone';

describe('kubeStatusTone', () => {
  it.each([
    ['Running', 'success'],
    ['Completed', 'success'],
    ['Succeeded', 'success'],
    ['Bound', 'success'],
    ['Active', 'success'],
    ['Ready', 'success'],
    ['Normal', 'success'],
    ['Available', 'success'],
    ['Pending', 'warning'],
    ['ContainerCreating', 'warning'],
    ['PodInitializing', 'warning'],
    ['Init:0/1', 'warning'],
    ['Terminating', 'warning'],
    ['Released', 'warning'],
    ['Warning', 'warning'],
    ['Ready,SchedulingDisabled', 'warning'],
    ['Failed', 'error'],
    ['Error', 'error'],
    ['CrashLoopBackOff', 'error'],
    ['ImagePullBackOff', 'error'],
    ['ErrImagePull', 'error'],
    ['OOMKilled', 'error'],
    ['Evicted', 'error'],
    ['NotReady', 'error'],
    ['Init:Error', 'error'],
    ['Init:CrashLoopBackOff', 'error'],
    ['Ready,DiskPressure', 'error'],
    ['Lost', 'error'],
    ['Hello', 'neutral'],
    ['', 'neutral'],
    ['—', 'neutral']
  ])('%s is %s', (text, tone) => {
    expect(kubeStatusTone(text)).toBe(tone);
  });
});
