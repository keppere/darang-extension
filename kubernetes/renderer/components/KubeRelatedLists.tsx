import { useCallback, useEffect, useMemo } from 'react';
import type { KubeObjectRef } from '@ext/kubernetes/shared/types';
import type { KubeLinkTarget } from '../columns';
import { useKubeList } from '../useKubeList';
import { relatedListsFor, type RelatedListSpec } from '../relatedLists';
import { KubeGrid } from './KubeGrid';

/** The most objects one related list reads (pages of 500). */
const MAX_READ = 5000;

interface RelatedListSectionProps {
  clusterId: string;
  parentRef: KubeObjectRef;
  spec: RelatedListSpec;
}

function RelatedListSection({ clusterId, parentRef, spec }: RelatedListSectionProps) {
  const { list, loading, loadingMore, error, loadMore } = useKubeList({
    clusterId,
    key: spec.key,
    namespace: spec.namespace,
    withObjects: true,
    labelSelector: spec.labelSelector,
    fieldSelector: spec.fieldSelector
  });

  // A related list is read to the end (up to a cap): a filter that runs here would otherwise miss what the next page holds.
  const more = !!list?.continue;
  const read = list?.rows.length ?? 0;
  useEffect(() => {
    if (more && !loadingMore && read < MAX_READ) void loadMore();
  }, [more, loadingMore, read, loadMore]);

  const { rows, links, rowKeys, count } = useMemo(() => {
    if (!list) {
      return { rows: [], links: [], rowKeys: [], count: 0 };
    }

    const items: Array<{ obj: Record<string, unknown>; ref: KubeObjectRef }> = [];
    const len = list.refs.length;
    for (let i = 0; i < len; i++) {
      const ref = list.refs[i];
      const obj = (list.objects?.[i] as Record<string, unknown> | undefined) ?? {};
      if (spec.filter && !spec.filter(obj, ref)) {
        continue;
      }
      items.push({ obj, ref });
    }

    if (spec.sort) {
      const sortFn = spec.sort;
      items.sort((a, b) => sortFn(a.obj, b.obj));
    }

    const gridRows: Array<Record<string, unknown>> = [];
    const gridLinks: Array<Record<string, KubeLinkTarget | undefined> | undefined> = [];
    const keys: string[] = [];

    for (const { obj, ref } of items) {
      gridRows.push(spec.row(obj, ref));

      if (spec.link) {
        const linkMap: Record<string, KubeLinkTarget | undefined> = {};
        for (const col of spec.columns) {
          const target = spec.link(obj, ref, col.name);
          if (target) linkMap[col.name] = target;
        }
        gridLinks.push(linkMap);
      } else {
        gridLinks.push(undefined);
      }

      const rowKey = spec.rowKey
        ? spec.rowKey(obj, ref)
        : String((obj.metadata as { uid?: string })?.uid ?? `${ref.namespace ?? ''}/${ref.name}`);
      keys.push(rowKey);
    }

    return { rows: gridRows, links: gridLinks, rowKeys: keys, count: items.length };
  }, [list, spec]);

  const rowKeyFn = useCallback(
    (_row: Record<string, unknown>, idx: number) => rowKeys[idx] ?? `#${idx}`,
    [rowKeys]
  );

  return (
    <div className="border-border flex flex-col gap-1.5 border-t pt-3">
      <div className="text-text-muted text-[10px] font-semibold tracking-wide uppercase">
        {spec.title} ({count}
        {more ? '+' : ''})
      </div>
      {loading && count === 0 ? (
        <div className="text-text-muted text-xs">Loading {spec.title.toLowerCase()}…</div>
      ) : error && count === 0 ? (
        <div className="text-text-muted text-xs italic">{error}</div>
      ) : (
        <KubeGrid
          clusterId={clusterId}
          namespace={spec.namespace ?? parentRef.namespace}
          columns={spec.columns}
          rows={rows}
          links={links}
          rowKey={rowKeyFn}
          emptyText="None"
        />
      )}
    </div>
  );
}

export function KubeRelatedLists({
  clusterId,
  refObj,
  object
}: {
  clusterId: string;
  refObj: KubeObjectRef;
  object: Record<string, unknown> | null;
}) {
  const specs = useMemo(() => relatedListsFor(refObj, object), [refObj, object]);

  if (specs.length === 0) return null;

  return (
    <div className="flex flex-col gap-4">
      {specs.map(spec => (
        <RelatedListSection
          key={`${spec.key.resource}:${spec.title}`}
          clusterId={clusterId}
          parentRef={refObj}
          spec={spec}
        />
      ))}
    </div>
  );
}
