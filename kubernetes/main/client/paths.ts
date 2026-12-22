import type { KubeResourceInfo } from '@ext/kubernetes/shared/types';

const enc = encodeURIComponent;

/** The URL path of a resource, a namespace's worth of it, or one named object. */
export function resourcePath(
  info: Pick<KubeResourceInfo, 'group' | 'version' | 'resource' | 'namespaced'>,
  options: { namespace?: string; name?: string } = {}
): string {
  const root = info.group
    ? `/apis/${enc(info.group)}/${enc(info.version)}`
    : `/api/${enc(info.version)}`;
  const scope = info.namespaced && options.namespace ? `/namespaces/${enc(options.namespace)}` : '';
  const name = options.name ? `/${enc(options.name)}` : '';
  return `${root}${scope}/${enc(info.resource)}${name}`;
}
