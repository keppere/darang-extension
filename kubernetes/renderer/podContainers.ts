const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** The containers of a pod, as `kubectl logs` and `exec` can name them: the ones that run, then the init ones. */
export function podContainers(pod: unknown): string[] {
  const spec = isObj(pod) && isObj(pod.spec) ? pod.spec : {};
  const names = (list: unknown) =>
    (Array.isArray(list) ? list : [])
      .filter(isObj)
      .map(c => (typeof c.name === 'string' ? c.name : ''))
      .filter(Boolean);
  return [
    ...names(spec.containers),
    ...names(spec.initContainers),
    ...names(spec.ephemeralContainers)
  ];
}

/**
 * Why a shell cannot be opened in a container, in words, or `undefined` when it is running (or the pod says nothing
 * about it). The API's own refusal for a container that is not running reads `unable to upgrade connection: container
 * not found ("c")` or `Unexpected server response: 400`.
 */
export function containerNotRunning(pod: unknown, container: string): string | undefined {
  const status = isObj(pod) && isObj(pod.status) ? pod.status : {};
  const all = [
    ...(Array.isArray(status.containerStatuses) ? status.containerStatuses : []),
    ...(Array.isArray(status.initContainerStatuses) ? status.initContainerStatuses : []),
    ...(Array.isArray(status.ephemeralContainerStatuses) ? status.ephemeralContainerStatuses : [])
  ].filter(isObj);
  const mine = all.find(c => c.name === container);
  const state = mine && isObj(mine.state) ? mine.state : undefined;
  if (state && isObj(state.running)) return undefined;
  if (state && isObj(state.terminated)) {
    const why =
      typeof state.terminated.reason === 'string' ? state.terminated.reason : 'terminated';
    const code =
      typeof state.terminated.exitCode === 'number' ? `, exit ${state.terminated.exitCode}` : '';
    return `The container "${container}" has finished (${why}${code}), so there is no shell to open in it.`;
  }
  if (state && isObj(state.waiting)) {
    const why =
      typeof state.waiting.reason === 'string' ? state.waiting.reason : 'waiting to start';
    return `The container "${container}" has not started yet (${why}), so there is no shell to open in it.`;
  }
  const phase = typeof status.phase === 'string' ? status.phase : '';
  if (!mine && (phase === 'Pending' || phase === 'Succeeded' || phase === 'Failed')) {
    return `The pod is ${phase}, so there is no running container to open a shell in.`;
  }
  return undefined;
}
