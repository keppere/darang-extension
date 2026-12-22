import type { KubeLinkTarget, KubeObject } from '../columns/types';
import {
  extractPvSourceRows,
  formatAge,
  formatCapacity,
  formatConditionsTable,
  formatCreatedAgeAndDate,
  formatNodeCapacityAllocatable,
  makeKubeLink,
  safeString
} from './storageAccessCluster.helpers';
import type { KindOverview, OverviewContext, OverviewRow, OverviewSection } from './types';
import {
  editBool,
  editEnum,
  editLocked,
  editQuantity,
  editString,
  editStringList,
  tableEdit,
  unsetRow
} from './editHelpers';

const IMMUTABLE = 'cannot be changed after creation';
const STORAGE_CLASS_IMMUTABLE = 'a StorageClass is immutable except allowVolumeExpansion';
const BINDING_ROLE_LOCKED = "a binding's role cannot be changed; delete and recreate it";

/** Storage, access control and cluster kinds (PVCs, PVs, StorageClasses, ServiceAccounts, Roles …, Nodes, Namespaces, Events). */
export const STORAGE_ACCESS_CLUSTER_OVERVIEWS: KindOverview[] = [
  // 1. PersistentVolumeClaim
  {
    group: '',
    kind: 'PersistentVolumeClaim',
    summarize: (obj: KubeObject, ctx: OverviewContext): OverviewSection[] => {
      const metadata = obj.metadata as KubeObject | undefined;
      const spec = obj.spec as KubeObject | undefined;
      const status = obj.status as KubeObject | undefined;
      const createdTs = metadata?.creationTimestamp as string | undefined;
      const ns = safeString(metadata?.namespace);

      const finalizers = Array.isArray(metadata?.finalizers) ? metadata.finalizers : [];
      const accessModes = Array.isArray(spec?.accessModes) ? spec.accessModes : [];
      const storageClassName = spec?.storageClassName as string | undefined;
      const volumeName = spec?.volumeName as string | undefined;
      const volumeMode = safeString(spec?.volumeMode, 'Filesystem');
      const capacityStorage = (status?.capacity as KubeObject | undefined)?.storage;
      const requestedStorage = (
        (spec?.resources as KubeObject | undefined)?.requests as KubeObject | undefined
      )?.storage;
      const storage = safeString(capacityStorage ?? requestedStorage, '—');
      const phase = safeString(status?.phase, 'Pending');

      const rows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatCreatedAgeAndDate(createdTs, ctx.now, ctx.zone)
        },
        {
          label: 'Name',
          value: safeString(metadata?.name),
          mono: true
        },
        {
          label: 'Namespace',
          value: ns || '—',
          ...(ns ? { link: { kind: 'Namespace', name: ns } } : {})
        }
      ];

      if (finalizers.length > 0) {
        rows.push({
          label: 'Finalizers',
          value: `${finalizers.length} Finalizers`
        });
      }

      rows.push(
        {
          label: 'Access Modes',
          value: accessModes.length > 0 ? accessModes.join(', ') : '—',
          ...(spec?.accessModes !== undefined
            ? {
                edit: editLocked(['spec', 'accessModes'], { type: 'stringList' }, IMMUTABLE)
              }
            : {})
        },
        {
          label: 'Storage Class Name',
          value: storageClassName || '—',
          mono: Boolean(storageClassName),
          ...(storageClassName ? { link: { kind: 'StorageClass', name: storageClassName } } : {}),
          ...(storageClassName !== undefined
            ? { edit: editLocked(['spec', 'storageClassName'], { type: 'string' }, IMMUTABLE) }
            : {})
        }
      );

      if (volumeName) {
        rows.push({
          label: 'Volume',
          value: volumeName,
          mono: true,
          link: { kind: 'PersistentVolume', name: volumeName },
          edit: editLocked(['spec', 'volumeName'], { type: 'string' }, IMMUTABLE)
        });
      }

      const isDistinctStorage = Boolean(
        requestedStorage && capacityStorage && requestedStorage !== capacityStorage
      );

      rows.push({
        label: 'Storage',
        value: storage,
        ...(!isDistinctStorage && requestedStorage !== undefined
          ? { edit: editQuantity(['spec', 'resources', 'requests', 'storage']) }
          : {})
      });

      if (isDistinctStorage) {
        rows.push(
          {
            label: 'Requested Capacity',
            value: safeString(requestedStorage),
            edit: editQuantity(['spec', 'resources', 'requests', 'storage'])
          },
          {
            label: 'Capacity',
            value: safeString(capacityStorage)
          }
        );
      }

      rows.push(
        {
          label: 'Volume Mode',
          value: volumeMode,
          ...(spec?.volumeMode !== undefined
            ? {
                edit: editLocked(
                  ['spec', 'volumeMode'],
                  { type: 'enum', options: ['Filesystem', 'Block'] },
                  IMMUTABLE
                )
              }
            : {})
        },
        {
          label: 'Pods',
          value: '—'
        },
        {
          label: 'Status',
          value: phase,
          tone: phase === 'Bound' ? 'ok' : phase === 'Lost' ? 'error' : 'warn'
        }
      );

      const sections: OverviewSection[] = [{ rows }];

      const selector = spec?.selector as KubeObject | undefined;
      if (selector) {
        const matchLabels = selector.matchLabels as Record<string, unknown> | undefined;
        const matchLabelsCount = matchLabels ? Object.keys(matchLabels).length : 0;
        const matchExpressions = Array.isArray(selector.matchExpressions)
          ? selector.matchExpressions
          : [];

        sections.push({
          title: 'Selector',
          rows: [
            {
              label: 'Match Labels',
              value: matchLabelsCount > 0 ? `${matchLabelsCount} Labels` : '—'
            },
            {
              label: 'Match Expressions',
              value: matchExpressions.length > 0 ? `${matchExpressions.length} Expressions` : '—'
            }
          ]
        });
      }

      return sections;
    }
  },

  // 2. PersistentVolume
  {
    group: '',
    kind: 'PersistentVolume',
    summarize: (obj: KubeObject, ctx: OverviewContext): OverviewSection[] => {
      const metadata = obj.metadata as KubeObject | undefined;
      const spec = obj.spec as KubeObject | undefined;
      const status = obj.status as KubeObject | undefined;
      const createdTs = metadata?.creationTimestamp as string | undefined;

      const finalizers = Array.isArray(metadata?.finalizers) ? metadata.finalizers : [];
      const accessModes = Array.isArray(spec?.accessModes) ? spec.accessModes : [];
      const storageClassName = spec?.storageClassName as string | undefined;
      const capacity = safeString((spec?.capacity as KubeObject | undefined)?.storage, '—');
      const reclaimPolicy = safeString(spec?.persistentVolumeReclaimPolicy, '—');
      const phase = safeString(status?.phase, 'Unknown');
      const volumeMode = safeString(spec?.volumeMode, 'Filesystem');

      const rows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatCreatedAgeAndDate(createdTs, ctx.now, ctx.zone)
        },
        {
          label: 'Name',
          value: safeString(metadata?.name),
          mono: true
        }
      ];

      if (finalizers.length > 0) {
        rows.push({
          label: 'Finalizers',
          value: `${finalizers.length} Finalizers`
        });
      }

      rows.push(
        {
          label: 'Capacity',
          value: capacity,
          ...((spec?.capacity as KubeObject | undefined)?.storage !== undefined
            ? { edit: editQuantity(['spec', 'capacity', 'storage']) }
            : {})
        },
        {
          label: 'Access Modes',
          value: accessModes.length > 0 ? accessModes.join(', ') : '—',
          ...(spec?.accessModes !== undefined
            ? { edit: editStringList(['spec', 'accessModes']) }
            : {})
        },
        {
          label: 'Reclaim Policy',
          value: reclaimPolicy,
          ...(spec?.persistentVolumeReclaimPolicy !== undefined
            ? {
                edit: editEnum(
                  ['spec', 'persistentVolumeReclaimPolicy'],
                  ['Retain', 'Delete', 'Recycle']
                )
              }
            : {})
        },
        {
          label: 'Storage Class Name',
          value: storageClassName || '—',
          mono: Boolean(storageClassName),
          ...(storageClassName ? { link: { kind: 'StorageClass', name: storageClassName } } : {}),
          ...(storageClassName !== undefined
            ? { edit: editString(['spec', 'storageClassName'], { clearable: true }) }
            : {})
        },
        {
          label: 'Status',
          value: phase,
          tone: phase === 'Bound' || phase === 'Available' ? 'ok' : 'error'
        },
        {
          label: 'Volume Mode',
          value: volumeMode,
          ...(spec?.volumeMode !== undefined
            ? {
                edit: editLocked(
                  ['spec', 'volumeMode'],
                  { type: 'enum', options: ['Filesystem', 'Block'] },
                  IMMUTABLE
                )
              }
            : {})
        }
      );

      if (Array.isArray(spec?.mountOptions) && spec.mountOptions.length > 0) {
        rows.push({
          label: 'Mount Options',
          value: spec.mountOptions.join(', '),
          edit: editStringList(['spec', 'mountOptions'], { clearable: true })
        });
      } else {
        rows.push(
          unsetRow('Mount Options', editStringList(['spec', 'mountOptions'], { clearable: true }))
        );
      }

      const sections: OverviewSection[] = [{ rows }];

      // Provider section
      const providerRows = extractPvSourceRows(spec);
      if (providerRows && providerRows.length > 0) {
        sections.push({
          title: 'Provider',
          rows: providerRows
        });
      }

      // Claim section
      const claimRef = spec?.claimRef as KubeObject | undefined;
      if (claimRef) {
        const kind = safeString(claimRef.kind, 'PersistentVolumeClaim');
        const name = safeString(claimRef.name);
        const namespace = safeString(claimRef.namespace);

        sections.push({
          title: 'Claim',
          rows: [
            {
              label: 'Type',
              value: kind
            },
            {
              label: 'Name',
              value: name || '—',
              mono: Boolean(name),
              ...(name ? { link: { kind, name, ...(namespace ? { namespace } : {}) } } : {})
            },
            {
              label: 'Namespace',
              value: namespace || '—',
              ...(namespace ? { link: { kind: 'Namespace', name: namespace } } : {})
            }
          ]
        });
      }

      // Node Affinity section
      const nodeAffinity = spec?.nodeAffinity as KubeObject | undefined;
      const req = nodeAffinity?.required as KubeObject | undefined;
      const terms = req?.nodeSelectorTerms as KubeObject[] | undefined;
      if (Array.isArray(terms) && terms.length > 0) {
        const lines: string[][] = [];
        for (const term of terms) {
          const exprs = Array.isArray(term?.matchExpressions) ? term.matchExpressions : [];
          for (const expr of exprs) {
            const e = expr as KubeObject;
            const key = safeString(e.key, '—');
            const op = safeString(e.operator, '—');
            const vals = Array.isArray(e.values) ? e.values.map(String).join(', ') : '—';
            lines.push([key, op, vals]);
          }
        }
        if (lines.length > 0) {
          sections.push({
            title: 'Node Affinity',
            rows: [],
            table: {
              headers: ['Key', 'Operator', 'Values'],
              kinds: ['text', 'text', 'text'],
              lines
            }
          });
        }
      }

      return sections;
    }
  },

  // 3. StorageClass
  {
    group: 'storage.k8s.io',
    kind: 'StorageClass',
    summarize: (obj: KubeObject, ctx: OverviewContext): OverviewSection[] => {
      const metadata = obj.metadata as KubeObject | undefined;
      const createdTs = metadata?.creationTimestamp as string | undefined;

      const annotations = (metadata?.annotations as Record<string, string> | undefined) || {};
      const isDefault =
        annotations['storageclass.kubernetes.io/is-default-class'] === 'true' ||
        annotations['storageclass.beta.kubernetes.io/is-default-class'] === 'true';

      const rows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatCreatedAgeAndDate(createdTs, ctx.now, ctx.zone)
        },
        {
          label: 'Name',
          value: safeString(metadata?.name),
          mono: true
        },
        {
          label: 'Provisioner',
          value: safeString(obj.provisioner, '—'),
          mono: true,
          ...(obj.provisioner !== undefined
            ? { edit: editLocked(['provisioner'], { type: 'string' }, STORAGE_CLASS_IMMUTABLE) }
            : {})
        },
        {
          label: 'Volume Binding Mode',
          value: safeString(obj.volumeBindingMode, 'Immediate'),
          ...(obj.volumeBindingMode !== undefined
            ? {
                edit: editLocked(
                  ['volumeBindingMode'],
                  { type: 'enum', options: ['Immediate', 'WaitForFirstConsumer'] },
                  STORAGE_CLASS_IMMUTABLE
                )
              }
            : {})
        },
        {
          label: 'Reclaim Policy',
          value: safeString(obj.reclaimPolicy, 'Delete'),
          ...(obj.reclaimPolicy !== undefined
            ? {
                edit: editLocked(
                  ['reclaimPolicy'],
                  { type: 'enum', options: ['Delete', 'Retain'] },
                  STORAGE_CLASS_IMMUTABLE
                )
              }
            : {})
        },
        obj.allowVolumeExpansion !== undefined
          ? {
              label: 'Allow Volume Expansion',
              value: obj.allowVolumeExpansion ? 'Yes' : 'No',
              edit: editBool(['allowVolumeExpansion'], { clearable: true })
            }
          : unsetRow(
              'Allow Volume Expansion',
              editBool(['allowVolumeExpansion'], { clearable: true })
            ),
        {
          label: 'Default',
          value: isDefault ? 'Yes' : 'No',
          tone: isDefault ? 'ok' : 'neutral'
        }
      ];

      if (Array.isArray(obj.mountOptions) && obj.mountOptions.length > 0) {
        rows.push({
          label: 'Mount Options',
          value: obj.mountOptions.join(', '),
          edit: editLocked(['mountOptions'], { type: 'stringList' }, STORAGE_CLASS_IMMUTABLE)
        });
      }

      const sections: OverviewSection[] = [{ rows }];

      // Parameters table
      if (obj.parameters && typeof obj.parameters === 'object') {
        const paramEntries = Object.entries(obj.parameters as Record<string, unknown>);
        if (paramEntries.length > 0) {
          sections.push({
            title: 'Parameters',
            rows: [],
            table: {
              headers: ['Parameter', 'Value'],
              kinds: ['text', 'text'],
              lines: paramEntries.map(([k, v]) => [k, safeString(v)])
            }
          });
        }
      }

      // Allowed topologies table
      if (Array.isArray(obj.allowedTopologies) && obj.allowedTopologies.length > 0) {
        const topoLines: string[][] = [];
        for (const topo of obj.allowedTopologies as KubeObject[]) {
          const exprs = Array.isArray(topo?.matchLabelExpressions)
            ? topo.matchLabelExpressions
            : [];
          for (const expr of exprs) {
            const e = expr as KubeObject;
            const key = safeString(e.key, '—');
            const vals = Array.isArray(e.values) ? e.values.map(String).join(', ') : '—';
            topoLines.push([key, vals]);
          }
        }
        if (topoLines.length > 0) {
          sections.push({
            title: 'Allowed Topologies',
            rows: [],
            table: {
              headers: ['Key', 'Values'],
              kinds: ['text', 'text'],
              lines: topoLines
            }
          });
        }
      }

      return sections;
    }
  },

  // 4. ServiceAccount
  {
    group: '',
    kind: 'ServiceAccount',
    summarize: (obj: KubeObject, ctx: OverviewContext): OverviewSection[] => {
      const metadata = obj.metadata as KubeObject | undefined;
      const createdTs = metadata?.creationTimestamp as string | undefined;
      const ns = safeString(metadata?.namespace);

      const secrets = (Array.isArray(obj.secrets) ? obj.secrets : []).filter((s): s is KubeObject =>
        Boolean(s && typeof s === 'object')
      );
      const imagePullSecrets = (
        Array.isArray(obj.imagePullSecrets) ? obj.imagePullSecrets : []
      ).filter((s): s is KubeObject => Boolean(s && typeof s === 'object'));

      const rows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatCreatedAgeAndDate(createdTs, ctx.now, ctx.zone)
        },
        {
          label: 'Name',
          value: safeString(metadata?.name),
          mono: true
        },
        {
          label: 'Namespace',
          value: ns || '—',
          ...(ns ? { link: { kind: 'Namespace', name: ns } } : {})
        },
        obj.automountServiceAccountToken !== undefined
          ? {
              label: 'Automount Token',
              value: obj.automountServiceAccountToken ? 'Yes' : 'No',
              edit: editBool(['automountServiceAccountToken'], { clearable: true })
            }
          : {
              ...unsetRow(
                'Automount Token',
                editBool(['automountServiceAccountToken'], { clearable: true })
              ),
              value: 'Yes'
            },
        {
          label: 'Secrets',
          value: `${secrets.length} Secret(s)`
        },
        {
          label: 'Image Pull Secrets',
          value: `${imagePullSecrets.length} Secret(s)`
        }
      ];

      const sections: OverviewSection[] = [{ rows }];

      if (secrets.length > 0) {
        sections.push({
          title: 'Secrets',
          rows: secrets.map(s => {
            const name = safeString(s.name);
            return {
              label: 'Secret',
              value: name,
              mono: true,
              link: { kind: 'Secret', name, ...(ns ? { namespace: ns } : {}) }
            };
          })
        });
      }

      if (imagePullSecrets.length > 0) {
        sections.push({
          title: 'Image Pull Secrets',
          rows: [],
          table: {
            headers: ['Secret'],
            kinds: ['link'],
            lines: imagePullSecrets.map(s => [safeString(s.name)]),
            links: imagePullSecrets.map(s => [
              safeString(s.name) ? makeKubeLink('Secret', safeString(s.name), ns) : undefined
            ]),
            edit: tableEdit({
              path: ['imagePullSecrets'],
              columns: [{ field: ['name'], control: { type: 'string' } }],
              addable: true,
              removable: true
            })
          }
        });
      }

      return sections;
    }
  },

  // 5. Role
  {
    group: 'rbac.authorization.k8s.io',
    kind: 'Role',
    summarize: (obj: KubeObject, ctx: OverviewContext): OverviewSection[] => {
      const metadata = obj.metadata as KubeObject | undefined;
      const createdTs = metadata?.creationTimestamp as string | undefined;
      const ns = safeString(metadata?.namespace);

      const rows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatCreatedAgeAndDate(createdTs, ctx.now, ctx.zone)
        },
        {
          label: 'Name',
          value: safeString(metadata?.name),
          mono: true
        },
        {
          label: 'Namespace',
          value: ns || '—',
          ...(ns ? { link: { kind: 'Namespace', name: ns } } : {})
        }
      ];

      const rawRules = Array.isArray(obj.rules) ? obj.rules : [];
      const lines: string[][] = rawRules.map(rule => {
        const r = rule as KubeObject;
        const resources = Array.isArray(r.resources) ? r.resources.map(String) : [];
        const verbs = Array.isArray(r.verbs) ? r.verbs.map(String) : [];
        const apiGroups = Array.isArray(r.apiGroups)
          ? r.apiGroups.map(g => (g === '' ? '""' : String(g)))
          : [];
        const resourceNames = Array.isArray(r.resourceNames) ? r.resourceNames.map(String) : [];
        const nonResourceURLs = Array.isArray(r.nonResourceURLs)
          ? r.nonResourceURLs.map(String)
          : [];

        return [
          apiGroups.length > 0 ? apiGroups.join(', ') : '*',
          resources.length > 0 ? resources.join(', ') : '*',
          resourceNames.length > 0 ? resourceNames.join(', ') : '—',
          verbs.length > 0 ? verbs.join(', ') : '*',
          nonResourceURLs.length > 0 ? nonResourceURLs.join(', ') : '—'
        ];
      });

      return [
        { rows },
        {
          title: 'Rules',
          rows: [],
          table: {
            headers: ['API Groups', 'Resources', 'Resource Names', 'Verbs', 'Non-Resource URLs'],
            kinds: ['text', 'text', 'text', 'text', 'text'],
            lines,
            edit: tableEdit({
              path: ['rules'],
              columns: [
                { field: ['apiGroups'], control: { type: 'stringList' } },
                { field: ['resources'], control: { type: 'stringList' } },
                { field: ['resourceNames'], control: { type: 'stringList' } },
                { field: ['verbs'], control: { type: 'stringList' } },
                undefined
              ],
              addable: true,
              removable: true
            })
          }
        }
      ];
    }
  },

  // 6. RoleBinding
  {
    group: 'rbac.authorization.k8s.io',
    kind: 'RoleBinding',
    summarize: (obj: KubeObject, ctx: OverviewContext): OverviewSection[] => {
      const metadata = obj.metadata as KubeObject | undefined;
      const createdTs = metadata?.creationTimestamp as string | undefined;
      const ns = safeString(metadata?.namespace);
      const roleRef = obj.roleRef as KubeObject | undefined;

      const rows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatCreatedAgeAndDate(createdTs, ctx.now, ctx.zone)
        },
        {
          label: 'Name',
          value: safeString(metadata?.name),
          mono: true
        },
        {
          label: 'Namespace',
          value: ns || '—',
          ...(ns ? { link: { kind: 'Namespace', name: ns } } : {})
        }
      ];

      const roleRefKind = safeString(roleRef?.kind, '—');
      const roleRefName = safeString(roleRef?.name, '—');
      const roleRefGroup = safeString(roleRef?.apiGroup, '—');

      const refRows: OverviewRow[] = [
        {
          label: 'Kind',
          value: roleRefKind,
          ...(roleRef?.kind !== undefined
            ? {
                edit: editLocked(
                  ['roleRef', 'kind'],
                  { type: 'enum', options: ['Role', 'ClusterRole'] },
                  BINDING_ROLE_LOCKED
                )
              }
            : {})
        },
        {
          label: 'Name',
          value: roleRefName,
          mono: roleRefName !== '—',
          ...(roleRefName !== '—'
            ? {
                link: {
                  kind: roleRefKind,
                  name: roleRefName,
                  ...(roleRefKind === 'Role' && ns ? { namespace: ns } : {})
                }
              }
            : {}),
          ...(roleRef?.name !== undefined
            ? { edit: editLocked(['roleRef', 'name'], { type: 'string' }, BINDING_ROLE_LOCKED) }
            : {})
        },
        {
          label: 'API Group',
          value: roleRefGroup,
          ...(roleRef?.apiGroup !== undefined
            ? {
                edit: editLocked(['roleRef', 'apiGroup'], { type: 'string' }, BINDING_ROLE_LOCKED)
              }
            : {})
        }
      ];

      const rawSubjects = Array.isArray(obj.subjects) ? obj.subjects : [];
      const lines: string[][] = [];
      const links: Array<Array<KubeLinkTarget | undefined>> = [];

      for (const sub of rawSubjects) {
        const s = sub as KubeObject;
        const kind = safeString(s.kind, '—');
        const name = safeString(s.name, '—');
        const subNs = safeString(s.namespace, ns || '—');
        const apiGroup = safeString(s.apiGroup, '—');

        lines.push([kind, name, subNs, apiGroup]);

        const lineLinks: Array<KubeLinkTarget | undefined> = [
          undefined,
          undefined,
          undefined,
          undefined
        ];
        if (kind === 'ServiceAccount' && name !== '—') {
          lineLinks[1] = makeKubeLink('ServiceAccount', name, subNs);
        }
        links.push(lineLinks);
      }

      return [
        { rows },
        {
          title: 'Reference',
          rows: refRows
        },
        {
          title: 'Bindings',
          rows: [],
          table: {
            headers: ['Kind', 'Name', 'Namespace', 'API Group'],
            kinds: ['text', 'link', 'text', 'text'],
            lines,
            links,
            edit: tableEdit({
              path: ['subjects'],
              columns: [
                {
                  field: ['kind'],
                  control: { type: 'enum', options: ['User', 'Group', 'ServiceAccount'] }
                },
                { field: ['name'], control: { type: 'string' } },
                { field: ['namespace'], control: { type: 'string' } },
                undefined
              ],
              addable: true,
              removable: true
            })
          }
        }
      ];
    }
  },

  // 7. ClusterRole
  {
    group: 'rbac.authorization.k8s.io',
    kind: 'ClusterRole',
    summarize: (obj: KubeObject, ctx: OverviewContext): OverviewSection[] => {
      const metadata = obj.metadata as KubeObject | undefined;
      const createdTs = metadata?.creationTimestamp as string | undefined;

      const rows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatCreatedAgeAndDate(createdTs, ctx.now, ctx.zone)
        },
        {
          label: 'Name',
          value: safeString(metadata?.name),
          mono: true
        }
      ];

      const rawRules = Array.isArray(obj.rules) ? obj.rules : [];
      const lines: string[][] = rawRules.map(rule => {
        const r = rule as KubeObject;
        const resources = Array.isArray(r.resources) ? r.resources.map(String) : [];
        const verbs = Array.isArray(r.verbs) ? r.verbs.map(String) : [];
        const apiGroups = Array.isArray(r.apiGroups)
          ? r.apiGroups.map(g => (g === '' ? '""' : String(g)))
          : [];
        const resourceNames = Array.isArray(r.resourceNames) ? r.resourceNames.map(String) : [];
        const nonResourceURLs = Array.isArray(r.nonResourceURLs)
          ? r.nonResourceURLs.map(String)
          : [];

        return [
          apiGroups.length > 0 ? apiGroups.join(', ') : '*',
          resources.length > 0 ? resources.join(', ') : '*',
          resourceNames.length > 0 ? resourceNames.join(', ') : '—',
          verbs.length > 0 ? verbs.join(', ') : '*',
          nonResourceURLs.length > 0 ? nonResourceURLs.join(', ') : '—'
        ];
      });

      const sections: OverviewSection[] = [
        { rows },
        {
          title: 'Rules',
          rows: [],
          table: {
            headers: ['API Groups', 'Resources', 'Resource Names', 'Verbs', 'Non-Resource URLs'],
            kinds: ['text', 'text', 'text', 'text', 'text'],
            lines,
            edit: tableEdit({
              path: ['rules'],
              columns: [
                { field: ['apiGroups'], control: { type: 'stringList' } },
                { field: ['resources'], control: { type: 'stringList' } },
                { field: ['resourceNames'], control: { type: 'stringList' } },
                { field: ['verbs'], control: { type: 'stringList' } },
                undefined
              ],
              addable: true,
              removable: true
            })
          }
        }
      ];

      // Aggregation rule section
      const agg = obj.aggregationRule as KubeObject | undefined;
      const selectors = Array.isArray(agg?.clusterRoleSelectors) ? agg.clusterRoleSelectors : [];
      if (selectors.length > 0) {
        const aggLines: string[][] = [];
        for (const sel of selectors as KubeObject[]) {
          const matchLabels = sel.matchLabels as Record<string, string> | undefined;
          const matchExpressions = Array.isArray(sel.matchExpressions) ? sel.matchExpressions : [];
          const labelsStr = matchLabels
            ? Object.entries(matchLabels)
                .map(([k, v]) => `${k}=${v}`)
                .join(', ')
            : '—';
          const exprsStr =
            matchExpressions.length > 0
              ? matchExpressions
                  .map(e => {
                    const ex = e as KubeObject;
                    return `${safeString(ex.key)} ${safeString(ex.operator)} ${(Array.isArray(ex.values) ? ex.values : []).join(',')}`;
                  })
                  .join(', ')
              : '—';
          aggLines.push([labelsStr, exprsStr]);
        }
        sections.push({
          title: 'Aggregation Rule',
          rows: [],
          table: {
            headers: ['Match Labels', 'Match Expressions'],
            kinds: ['text', 'text'],
            lines: aggLines
          }
        });
      }

      return sections;
    }
  },

  // 8. ClusterRoleBinding
  {
    group: 'rbac.authorization.k8s.io',
    kind: 'ClusterRoleBinding',
    summarize: (obj: KubeObject, ctx: OverviewContext): OverviewSection[] => {
      const metadata = obj.metadata as KubeObject | undefined;
      const createdTs = metadata?.creationTimestamp as string | undefined;
      const roleRef = obj.roleRef as KubeObject | undefined;

      const rows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatCreatedAgeAndDate(createdTs, ctx.now, ctx.zone)
        },
        {
          label: 'Name',
          value: safeString(metadata?.name),
          mono: true
        }
      ];

      const roleRefKind = safeString(roleRef?.kind, '—');
      const roleRefName = safeString(roleRef?.name, '—');
      const roleRefGroup = safeString(roleRef?.apiGroup, '—');

      const refRows: OverviewRow[] = [
        {
          label: 'Kind',
          value: roleRefKind,
          ...(roleRef?.kind !== undefined
            ? {
                edit: editLocked(
                  ['roleRef', 'kind'],
                  { type: 'enum', options: ['Role', 'ClusterRole'] },
                  BINDING_ROLE_LOCKED
                )
              }
            : {})
        },
        {
          label: 'Name',
          value: roleRefName,
          mono: roleRefName !== '—',
          ...(roleRefName !== '—' ? { link: { kind: roleRefKind, name: roleRefName } } : {}),
          ...(roleRef?.name !== undefined
            ? { edit: editLocked(['roleRef', 'name'], { type: 'string' }, BINDING_ROLE_LOCKED) }
            : {})
        },
        {
          label: 'API Group',
          value: roleRefGroup,
          ...(roleRef?.apiGroup !== undefined
            ? {
                edit: editLocked(['roleRef', 'apiGroup'], { type: 'string' }, BINDING_ROLE_LOCKED)
              }
            : {})
        }
      ];

      const rawSubjects = Array.isArray(obj.subjects) ? obj.subjects : [];
      const lines: string[][] = [];
      const links: Array<Array<KubeLinkTarget | undefined>> = [];

      for (const sub of rawSubjects) {
        const s = sub as KubeObject;
        const kind = safeString(s.kind, '—');
        const name = safeString(s.name, '—');
        const subNs = safeString(s.namespace, '—');
        const apiGroup = safeString(s.apiGroup, '—');

        lines.push([kind, name, subNs, apiGroup]);

        const lineLinks: Array<KubeLinkTarget | undefined> = [
          undefined,
          undefined,
          undefined,
          undefined
        ];
        if (kind === 'ServiceAccount' && name !== '—') {
          lineLinks[1] = makeKubeLink('ServiceAccount', name, subNs);
        }
        links.push(lineLinks);
      }

      return [
        { rows },
        {
          title: 'Reference',
          rows: refRows
        },
        {
          title: 'Bindings',
          rows: [],
          table: {
            headers: ['Kind', 'Name', 'Namespace', 'API Group'],
            kinds: ['text', 'link', 'text', 'text'],
            lines,
            links,
            edit: tableEdit({
              path: ['subjects'],
              columns: [
                {
                  field: ['kind'],
                  control: { type: 'enum', options: ['User', 'Group', 'ServiceAccount'] }
                },
                { field: ['name'], control: { type: 'string' } },
                { field: ['namespace'], control: { type: 'string' } },
                undefined
              ],
              addable: true,
              removable: true
            })
          }
        }
      ];
    }
  },

  // 9. Node
  {
    group: '',
    kind: 'Node',
    summarize: (obj: KubeObject, ctx: OverviewContext): OverviewSection[] => {
      const metadata = obj.metadata as KubeObject | undefined;
      const spec = obj.spec as KubeObject | undefined;
      const status = obj.status as KubeObject | undefined;
      const createdTs = metadata?.creationTimestamp as string | undefined;

      const rows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatCreatedAgeAndDate(createdTs, ctx.now, ctx.zone)
        },
        {
          label: 'Name',
          value: safeString(metadata?.name),
          mono: true
        }
      ];

      if (spec?.unschedulable !== undefined) {
        rows.push({
          label: 'Unschedulable',
          value: spec.unschedulable ? 'Yes' : 'No',
          tone: spec.unschedulable ? 'warn' : 'ok',
          edit: editBool(['spec', 'unschedulable'], { clearable: true })
        });
      } else {
        rows.push(
          unsetRow('Unschedulable', editBool(['spec', 'unschedulable'], { clearable: true }))
        );
      }

      if (spec?.podCIDR) {
        rows.push({
          label: 'Pod CIDR',
          value: safeString(spec.podCIDR),
          mono: true,
          edit: editLocked(['spec', 'podCIDR'], { type: 'string' }, IMMUTABLE)
        });
      }

      if (Array.isArray(spec?.podCIDRs) && spec.podCIDRs.length > 1) {
        rows.push({
          label: 'Pod CIDRs',
          value: spec.podCIDRs.join(', '),
          mono: true,
          edit: editLocked(['spec', 'podCIDRs'], { type: 'stringList' }, IMMUTABLE)
        });
      }

      if (spec?.providerID) {
        rows.push({
          label: 'Provider ID',
          value: safeString(spec.providerID),
          edit: editLocked(['spec', 'providerID'], { type: 'string' }, IMMUTABLE)
        });
      }

      const sections: OverviewSection[] = [{ rows }];

      // Addresses table
      const addresses = Array.isArray(status?.addresses) ? status.addresses : [];
      if (addresses.length > 0) {
        sections.push({
          title: 'Addresses',
          rows: [],
          table: {
            headers: ['Type', 'Address'],
            kinds: ['text', 'text'],
            lines: addresses.map(a => {
              const addr = a as KubeObject;
              return [safeString(addr.type, '—'), safeString(addr.address, '—')];
            })
          }
        });
      }

      // Capacity & Allocatable table
      const cap = status?.capacity as Record<string, string> | undefined;
      const alloc = status?.allocatable as Record<string, string> | undefined;
      if (cap || alloc) {
        sections.push({
          title: 'Capacity & Allocatable',
          rows: [],
          table: {
            headers: ['Resource', 'Capacity', 'Allocatable'],
            kinds: ['text', 'text', 'text'],
            lines: formatNodeCapacityAllocatable(cap, alloc)
          }
        });
      }

      // Conditions table
      const conditionsTable = formatConditionsTable(
        status?.conditions,
        'lastHeartbeatTime',
        ctx.zone
      );
      if (conditionsTable) {
        sections.push({
          title: 'Conditions',
          rows: [],
          table: conditionsTable
        });
      }

      // Taints table
      const taints = Array.isArray(spec?.taints) ? spec.taints : [];
      sections.push({
        title: 'Taints',
        rows: [],
        table: {
          headers: ['Key', 'Value', 'Effect'],
          kinds: ['text', 'text', 'text'],
          lines: taints.map(t => {
            const taint = t as KubeObject;
            return [
              safeString(taint.key, '—'),
              safeString(taint.value, '—'),
              safeString(taint.effect, '—')
            ];
          }),
          edit: tableEdit({
            path: ['spec', 'taints'],
            columns: [
              { field: ['key'], control: { type: 'string' } },
              { field: ['value'], control: { type: 'string' } },
              {
                field: ['effect'],
                control: {
                  type: 'enum',
                  options: ['NoSchedule', 'PreferNoSchedule', 'NoExecute']
                }
              }
            ],
            addable: true,
            removable: true,
            newItem: { effect: 'NoSchedule' }
          })
        }
      });

      // System info section
      const nodeInfo = status?.nodeInfo as KubeObject | undefined;
      if (nodeInfo) {
        const sysRows: OverviewRow[] = [
          { label: 'OS Image', value: safeString(nodeInfo.osImage, '—') },
          { label: 'Kernel version', value: safeString(nodeInfo.kernelVersion, '—') },
          { label: 'Container runtime', value: safeString(nodeInfo.containerRuntimeVersion, '—') },
          { label: 'Kubelet version', value: safeString(nodeInfo.kubeletVersion, '—') }
        ];
        if (nodeInfo.kubeProxyVersion) {
          sysRows.push({
            label: 'Kube-proxy version',
            value: safeString(nodeInfo.kubeProxyVersion)
          });
        }
        sysRows.push(
          { label: 'Architecture', value: safeString(nodeInfo.architecture, '—') },
          { label: 'Operating system', value: safeString(nodeInfo.operatingSystem, '—') }
        );
        if (nodeInfo.bootID) {
          sysRows.push({ label: 'Boot ID', value: safeString(nodeInfo.bootID), mono: true });
        }
        if (nodeInfo.machineID) {
          sysRows.push({ label: 'Machine ID', value: safeString(nodeInfo.machineID), mono: true });
        }
        if (nodeInfo.systemUUID) {
          sysRows.push({
            label: 'System UUID',
            value: safeString(nodeInfo.systemUUID),
            mono: true
          });
        }

        sections.push({
          title: 'System Info',
          rows: sysRows
        });
      }

      // Images table (collapsed)
      const images = Array.isArray(status?.images) ? status.images : [];
      if (images.length > 0) {
        sections.push({
          title: 'Images',
          collapsed: true,
          rows: [],
          table: {
            headers: ['Names', 'Size'],
            kinds: ['text', 'text'],
            lines: images.map(img => {
              const image = img as KubeObject;
              const names = Array.isArray(image.names) ? image.names.join(', ') : '—';
              const size = formatCapacity(Number(image.sizeBytes) || 0);
              return [names, size];
            })
          }
        });
      }

      // Volumes in use / attached (collapsed)
      const volumesInUse = Array.isArray(status?.volumesInUse) ? status.volumesInUse : [];
      const volumesAttached = Array.isArray(status?.volumesAttached) ? status.volumesAttached : [];
      if (volumesInUse.length > 0 || volumesAttached.length > 0) {
        const volumeLines: string[][] = [];
        for (const v of volumesAttached) {
          const vol = v as KubeObject;
          volumeLines.push([
            safeString(vol.name, '—'),
            'Attached',
            safeString(vol.devicePath, '—')
          ]);
        }
        for (const v of volumesInUse) {
          volumeLines.push([safeString(v, '—'), 'In Use', '—']);
        }

        sections.push({
          title: 'Volumes',
          collapsed: true,
          rows: [],
          table: {
            headers: ['Volume', 'Status', 'Device Path'],
            kinds: ['text', 'text', 'text'],
            lines: volumeLines
          }
        });
      }

      return sections;
    }
  },

  // 10. Namespace
  {
    group: '',
    kind: 'Namespace',
    summarize: (obj: KubeObject, ctx: OverviewContext): OverviewSection[] => {
      const metadata = obj.metadata as KubeObject | undefined;
      const status = obj.status as KubeObject | undefined;
      const createdTs = metadata?.creationTimestamp as string | undefined;
      const phase = safeString(status?.phase, 'Active');

      const rows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatCreatedAgeAndDate(createdTs, ctx.now, ctx.zone)
        },
        {
          label: 'Name',
          value: safeString(metadata?.name),
          mono: true
        },
        {
          label: 'Status',
          value: phase,
          tone: phase === 'Active' ? 'ok' : 'warn'
        }
      ];

      return [{ rows }];
    }
  },

  // 11. Event
  {
    group: '',
    kind: 'Event',
    summarize: (obj: KubeObject, ctx: OverviewContext): OverviewSection[] => {
      const metadata = obj.metadata as KubeObject | undefined;
      const createdTs = metadata?.creationTimestamp as string | undefined;
      const ns = safeString(metadata?.namespace);
      const source = obj.source as KubeObject | undefined;
      const series = obj.series as KubeObject | undefined;

      // In core v1: involvedObject; in events.k8s.io: regarding
      const involved = (obj.involvedObject || obj.regarding) as KubeObject | undefined;
      const related = (obj.related || obj.relatedObject) as KubeObject | undefined;

      const firstTimestamp = (obj.firstTimestamp || series?.lastObservedTime) as string | undefined;
      const lastTimestamp = (obj.lastTimestamp || series?.lastObservedTime) as string | undefined;
      const eventTime = obj.eventTime as string | undefined;
      const count = obj.count ?? series?.count ?? 1;
      const type = safeString(obj.type, 'Normal');

      const reportingComponent = safeString(
        obj.reportingComponent || obj.reportingController || source?.component
      );
      const reportingInstance = safeString(obj.reportingInstance || source?.host);

      const rows: OverviewRow[] = [
        {
          label: 'Created',
          value: createdTs ? `${formatAge(createdTs, ctx.now)} ago` : '—'
        },
        {
          label: 'Name',
          value: safeString(metadata?.name),
          mono: true
        },
        {
          label: 'Namespace',
          value: ns || '—',
          ...(ns ? { link: { kind: 'Namespace', name: ns } } : {})
        },
        {
          label: 'Message',
          value: safeString(obj.message || obj.note)
        },
        {
          label: 'Reason',
          value: safeString(obj.reason, '—')
        },
        {
          label: 'Source',
          value: reportingComponent || '—'
        },
        {
          label: 'First seen',
          value: firstTimestamp ? `${formatAge(firstTimestamp, ctx.now)} ago` : '—'
        },
        {
          label: 'Last seen',
          value: lastTimestamp ? `${formatAge(lastTimestamp, ctx.now)} ago` : '—'
        }
      ];

      if (eventTime) {
        rows.push({
          label: 'Event Time',
          value: `${formatAge(eventTime, ctx.now)} ago`
        });
      }

      rows.push(
        {
          label: 'Count',
          value: String(count)
        },
        {
          label: 'Type',
          value: type,
          tone: type === 'Warning' ? 'warn' : 'neutral'
        }
      );

      if (obj.action) {
        rows.push({
          label: 'Action',
          value: safeString(obj.action)
        });
      }

      if (reportingInstance) {
        rows.push({
          label: 'Reporting Instance',
          value: reportingInstance
        });
      }

      const sections: OverviewSection[] = [{ rows }];

      // Involved / regarding object section
      if (involved) {
        const involvedName = safeString(involved.name, '—');
        const involvedKind = safeString(involved.kind, '—');
        const involvedNs = safeString(involved.namespace, ns || '—');
        const involvedField = safeString(involved.fieldPath);
        const involvedApi = safeString(involved.apiVersion);

        const involvedRows: OverviewRow[] = [
          {
            label: 'Name',
            value: involvedName,
            mono: involvedName !== '—',
            ...(involvedName !== '—'
              ? {
                  link: {
                    kind: involvedKind !== '—' ? involvedKind : '',
                    name: involvedName,
                    ...(involvedNs !== '—' ? { namespace: involvedNs } : {})
                  }
                }
              : {})
          },
          {
            label: 'Namespace',
            value: involvedNs,
            ...(involvedNs !== '—' ? { link: { kind: 'Namespace', name: involvedNs } } : {})
          },
          {
            label: 'Kind',
            value: involvedKind
          }
        ];

        if (involvedApi) {
          involvedRows.push({
            label: 'API Version',
            value: involvedApi,
            mono: true
          });
        }

        if (involvedField) {
          involvedRows.push({
            label: 'Field Path',
            value: involvedField
          });
        }

        sections.push({
          title: 'Involved object',
          rows: involvedRows
        });
      }

      // Related object section (if present)
      if (related) {
        const relName = safeString(related.name, '—');
        const relKind = safeString(related.kind, '—');
        const relNs = safeString(related.namespace, ns || '—');
        const relApi = safeString(related.apiVersion);

        const relRows: OverviewRow[] = [
          {
            label: 'Name',
            value: relName,
            mono: relName !== '—',
            ...(relName !== '—'
              ? {
                  link: {
                    kind: relKind !== '—' ? relKind : '',
                    name: relName,
                    ...(relNs !== '—' ? { namespace: relNs } : {})
                  }
                }
              : {})
          },
          {
            label: 'Namespace',
            value: relNs,
            ...(relNs !== '—' ? { link: { kind: 'Namespace', name: relNs } } : {})
          },
          {
            label: 'Kind',
            value: relKind
          }
        ];

        if (relApi) {
          relRows.push({
            label: 'API Version',
            value: relApi,
            mono: true
          });
        }

        sections.push({
          title: 'Related object',
          rows: relRows
        });
      }

      return sections;
    }
  }
];
