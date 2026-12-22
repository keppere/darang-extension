import { kubeApi } from './kube.api';
import { hostDialogs } from '@host/renderer/dialogs';
import { openKubeToolTab } from './kubeTabs';
import type { KubeObjectRef } from '@ext/kubernetes/shared/types';
import { labelSelectorOf } from '@ext/kubernetes/shared/kubeSelector';
import { errorMessage } from '@shared/utils/errors';

// Open the cluster tools in a tab under their cluster. Each asks for one tab, or for a fresh one.

export const openKubeRbac = (clusterId: string, namespace?: string): string =>
  openKubeToolTab(clusterId, 'rbac', 'Access', { namespace }, 'rbac');

/** Forwards; with an object, the form starts on that Service or pod. */
export const openKubeForwards = (clusterId: string, ref?: KubeObjectRef): string =>
  openKubeToolTab(clusterId, 'forwards', 'Forwards', ref ? { ref } : undefined, 'forwards');

export const openKubeHelm = (
  clusterId: string,
  release?: { namespace: string; name: string }
): string =>
  openKubeToolTab(
    clusterId,
    'helm',
    release ? `Helm · ${release.name}` : 'Helm',
    release ? { release } : undefined,
    release ? `helm:${release.namespace}/${release.name}` : 'helm'
  );

/** The cluster's Applications list: one tab per cluster. */
export const openKubeApplications = (clusterId: string): string =>
  openKubeToolTab(clusterId, 'applications', 'Applications', undefined, 'applications');

/** One application's page: one tab per namespace and instance. */
export const openKubeApplication = (
  clusterId: string,
  application: { namespace: string; instance: string; labelSelector?: string }
): string => {
  const labelSelector =
    application.labelSelector ??
    (application.instance ? `app.kubernetes.io/instance=${application.instance}` : undefined);
  return openKubeToolTab(
    clusterId,
    'application',
    application.instance,
    { application: { ...application, labelSelector } },
    `application:${application.namespace}/${application.instance}`
  );
};

export const openKubeCreate = (clusterId: string, namespace?: string, template?: string): string =>
  openKubeToolTab(clusterId, 'create', 'Create', { namespace, template }, undefined);

/** A new local kubectl every time: two are two tabs. */
export const openKubeKubectl = (clusterId: string): string =>
  openKubeToolTab(clusterId, 'kubectl', 'kubectl');

/** A new cluster terminal every time: two are two tabs. */
export const openKubeTerminal = (clusterId: string, opts?: { run?: string }): string =>
  openKubeToolTab(
    clusterId,
    'terminal',
    'Terminal',
    opts?.run ? { runCommand: opts.run } : undefined
  );

export const openKubeMultiList = (
  clusterId: string,
  resource: { group: string; version: string; resource: string },
  title: string
): string =>
  openKubeToolTab(
    clusterId,
    'multi-list',
    `${title} · all clusters`,
    { resource },
    `multi:${resource.group}/${resource.resource}`
  );

export const openKubeCompare = (clusterId: string, ref: KubeObjectRef): string =>
  openKubeToolTab(clusterId, 'compare', `Compare · ${ref.name}`, { ref });

/** What can be read as merged logs: an object that selects pods. */
export function mergedLogsSelector(
  object: unknown,
  ref: KubeObjectRef
): { namespace: string; labelSelector: string; label: string } | undefined {
  const labelSelector = labelSelectorOf(object);
  if (!labelSelector || !ref.namespace) return undefined;
  return {
    namespace: ref.namespace,
    labelSelector,
    label: `${ref.kind ?? ref.resource}/${ref.name}`
  };
}

/**
 * Open the merged log of the pods an object stands for (a workload or a Service). The object is read for its
 * selector; one that selects nothing is said so.
 */
export async function openMergedLogsFor(clusterId: string, ref: KubeObjectRef): Promise<void> {
  try {
    const object = JSON.parse(
      await kubeApi.object({ id: clusterId, ref, format: 'json' })
    ) as unknown;
    const selector = mergedLogsSelector(object, ref);
    if (!selector)
      throw new Error(`${ref.kind ?? ref.resource} ${ref.name} does not select any pods.`);
    openKubeMergedLogs(clusterId, selector);
  } catch (err) {
    await hostDialogs.alert({
      title: 'No logs to merge',
      message: errorMessage(err)
    });
  }
}

export const openKubeMergedLogs = (
  clusterId: string,
  selector: { namespace: string; labelSelector: string; label: string }
): string =>
  openKubeToolTab(
    clusterId,
    'merged-logs',
    `Logs · ${selector.label}`,
    { selector },
    `logs:${selector.namespace}/${selector.labelSelector}`
  );
