import { describe, expect, it } from 'vitest';
import { containerNotRunning, podContainers } from './podContainers';

describe('podContainers', () => {
  it('lists the running containers, then init and ephemeral ones', () => {
    expect(
      podContainers({
        spec: {
          containers: [{ name: 'api' }, { name: 'sidecar' }],
          initContainers: [{ name: 'migrate' }],
          ephemeralContainers: [{ name: 'debug' }]
        }
      })
    ).toEqual(['api', 'sidecar', 'migrate', 'debug']);
  });

  it('copes with a pod that says nothing, or something odd', () => {
    expect(podContainers(null)).toEqual([]);
    expect(podContainers({ spec: { containers: [{}, 3, { name: 'ok' }] } })).toEqual(['ok']);
  });
});

describe('containerNotRunning', () => {
  const pod = (status: unknown) => ({ spec: { containers: [{ name: 'c' }] }, status });

  it('says nothing about a container that runs', () => {
    expect(
      containerNotRunning(
        pod({ phase: 'Running', containerStatuses: [{ name: 'c', state: { running: {} } }] }),
        'c'
      )
    ).toBeUndefined();
  });

  it('says a container has finished, with the reason and the exit code', () => {
    const text = containerNotRunning(
      pod({
        phase: 'Succeeded',
        containerStatuses: [
          { name: 'c', state: { terminated: { reason: 'Completed', exitCode: 0 } } }
        ]
      }),
      'c'
    );
    expect(text).toContain('has finished (Completed, exit 0)');
  });

  it('says why one that never started has not', () => {
    expect(
      containerNotRunning(
        pod({
          phase: 'Pending',
          containerStatuses: [{ name: 'c', state: { waiting: { reason: 'ImagePullBackOff' } } }]
        }),
        'c'
      )
    ).toContain('has not started yet (ImagePullBackOff)');
  });

  it('names the pod phase when no container has a status yet', () => {
    expect(containerNotRunning(pod({ phase: 'Pending' }), 'c')).toContain('The pod is Pending');
    expect(containerNotRunning({}, 'c')).toBeUndefined();
  });
});
