import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent
} from 'react';
import { Search } from 'lucide-react';
import {
  ContextMenu,
  ErrorBoundary,
  Input,
  Select,
  TreeHeader,
  type MenuItem,
  VirtualTree
} from '@host/renderer/ui';
import { KubeClusterIcon } from '../kubeIcons';
import { LauncherRowView } from '@host/renderer/launcherApps';
import { useActivationFocus, useLauncherList } from '@host/renderer/launcherApps';
import type { LauncherRow } from '@host/renderer/launcherApps';
import { kubeApi } from '../kube.api';
import { scopeOf, useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';
import { buildKubeRows, groupRowKey, type KubeNode, type KubeTreeState } from '../kubeTree';
import { useKubeTreeStore } from '../kubeTree.store';
import { kubeKindMenu, kubeObjectMenu } from '../objectMenu';
import { openKubeKind, openKubeObject } from '../openKubeObject';
import { openKubePage } from '../openKubePage';
import { openKubeApplication } from '../openKubeTool';
import { KubeDetailPane } from './KubeDetailPane';
import { errorMessage } from '@shared/utils/errors';

const DEFAULT_SPLIT = 0.6;
const MIN_SPLIT = 0.2;
const MAX_SPLIT = 0.8;
const clampSplit = (at: number) => Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, at));
const ALL_NAMESPACES = '\u0000all';
const rowId = (tabId: string, index: number) => `kube-resources-${tabId}-row-${index}`;
const NO_STATE: KubeTreeState = { expanded: new Set(), contents: {} };

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

/**
 * A cluster's navigation tab: the kinds it serves, grouped, and the objects of the ones you open, with the
 * selected row's details beside them. The cluster's counterpart of the database Schema tab (and it uses the
 * same rows, keys and split), kept first in its section and never closed on its own.
 */
export function KubeResourcesTab({ tab, isActive }: { tab: KubeTab; isActive: boolean }) {
  const clusterId = tab.kubeClusterId ?? '';
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const resources = useKubeStore(s => s.resources[clusterId]);
  const scopes = useKubeStore(s => s.scope);
  const loadResources = useKubeStore(s => s.loadResources);
  const setScope = useKubeStore(s => s.setScope);
  const tree = useKubeTreeStore(s => s.byCluster[clusterId]);

  const scope = scopeOf(cluster, scopes);
  const [namespaces, setNamespaces] = useState<string[]>([]);
  // A failure is that cluster's own: another cluster starts without one.
  const [failure, setFailure] = useState({ clusterId: '', message: '' });
  const error = failure.clusterId === clusterId ? failure.message : '';
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [hover, setHover] = useState(-1);
  const [split, setSplit] = useState(DEFAULT_SPLIT);
  const panesRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);

  useActivationFocus(isActive, () => filterRef.current?.focus({ preventScroll: true }));

  // What the cluster serves, and which namespaces it has (an account that may not list them sees none).
  useEffect(() => {
    if (!clusterId || resources) return;
    loadResources(clusterId).catch(err => setFailure({ clusterId, message: errorMessage(err) }));
  }, [clusterId, resources, loadResources]);
  useEffect(() => {
    if (!clusterId || !resources) return;
    void kubeApi
      .namespaces(clusterId)
      .then(setNamespaces)
      .catch(() => setNamespaces([]));
  }, [clusterId, resources]);

  // A different namespace means what was listed is for another scope.
  useEffect(() => {
    if (resources) useKubeTreeStore.getState().rescope(clusterId, resources, scope);
  }, [clusterId, resources, scope]);

  // The first visit opens Workloads, as benPocket's sidebar does; after that the tree is where the user left it.
  useEffect(() => {
    if (clusterId && !useKubeTreeStore.getState().byCluster[clusterId]) {
      useKubeTreeStore.getState().expand(clusterId, groupRowKey('workloads'));
    }
  }, [clusterId]);

  const state = useMemo<KubeTreeState>(
    () =>
      tree
        ? {
            expanded: new Set(tree.expanded),
            contents: tree.contents,
            applications: tree.applications
          }
        : NO_STATE,
    [tree]
  );
  const { rows, nodes } = useMemo(
    () => buildKubeRows(resources ?? [], state, query.trim(), scope === undefined),
    [resources, state, query, scope]
  );

  const { highlight, setHighlight, move, highlightedRow } = useLauncherList(rows, query.trim());
  const selected = highlightedRow ? nodes.get(highlightedRow.key) : undefined;

  const hasOpen = (tree?.expanded.length ?? 0) > 0;
  const scopeValue = scope ?? ALL_NAMESPACES;
  const namespaceOptions = useMemo(() => {
    const names = new Set(namespaces);
    if (scope) names.add(scope);
    return [
      { value: ALL_NAMESPACES, label: 'All namespaces' },
      ...[...names].sort().map(name => ({ value: name, label: name }))
    ];
  }, [namespaces, scope]);

  const toggle = useCallback(
    (row: LauncherRow, node: KubeNode | undefined, open?: boolean) => {
      const store = useKubeTreeStore.getState();
      const kind = node?.type === 'kind' ? node.info : undefined;
      const isOpen = !!row.expanded;
      if (open === isOpen) return;
      if (open === undefined) store.toggle(clusterId, row.key, kind, scope);
      else if (open) store.expand(clusterId, row.key, kind, scope);
      else store.collapse(clusterId, row.key);
    },
    [clusterId, scope]
  );

  const activate = useCallback(
    (row: LauncherRow) => {
      const node = nodes.get(row.key);
      if (!node) return;
      if (node.type === 'page') {
        openKubePage(clusterId, node.page);
      } else if (node.type === 'application') openKubeApplication(clusterId, node.app);
      else if (node.type === 'object') openKubeObject(clusterId, node.ref);
      else if (node.type === 'kind') openKubeKind(clusterId, node.info);
      else toggle(row, node);
    },
    [clusterId, nodes, toggle]
  );

  const menuFor = useCallback(
    (row: LauncherRow): MenuItem[] => {
      const node = nodes.get(row.key);
      if (!node) return [];
      if (node.type === 'page') {
        const page = node.page;
        return [
          {
            label: 'Open',
            onClick: () => openKubePage(clusterId, page)
          }
        ];
      }
      if (node.type === 'application') {
        return [{ label: 'Open', onClick: () => openKubeApplication(clusterId, node.app) }];
      }
      if (node.type === 'object') return kubeObjectMenu(clusterId, node.ref);
      if (node.type === 'kind') {
        return kubeKindMenu(
          clusterId,
          node.info,
          () => void useKubeTreeStore.getState().load(clusterId, node.info, scope)
        );
      }
      return [{ label: row.expanded ? 'Collapse' : 'Expand', onClick: () => toggle(row, node) }];
    },
    [clusterId, nodes, scope, toggle]
  );

  const openMenu = (e: MouseEvent, row: LauncherRow, index: number) => {
    setHighlight(index);
    setMenu({ x: e.clientX, y: e.clientY, items: menuFor(row) });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      move(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter' && highlightedRow) {
      e.preventDefault();
      activate(highlightedRow);
    } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !query && highlightedRow) {
      // With text in the field the arrows move the caret.
      const node = nodes.get(highlightedRow.key);
      if (!highlightedRow.expandable) return;
      e.preventDefault();
      toggle(highlightedRow, node, e.key === 'ArrowRight');
    } else if (e.key === 'Escape' && query) {
      e.preventDefault();
      setQuery('');
    }
  };

  const dividerMove = (e: PointerEvent) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const box = panesRef.current?.getBoundingClientRect();
    if (box?.width) setSplit(clampSplit((e.clientX - box.left) / box.width));
  };
  const dividerKey = (e: KeyboardEvent) => {
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      setSplit(e.key === 'Home' ? MIN_SPLIT : MAX_SPLIT);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      setSplit(s => clampSplit(s + (e.key === 'ArrowRight' ? 0.05 : -0.05)));
    }
  };

  return (
    <div ref={panesRef} className="bg-bg-base flex h-full w-full min-w-0">
      <div
        className="border-border flex min-w-[220px] flex-col border-r"
        style={{ flex: `${split} 1 0%` }}
        onKeyDown={onKeyDown}
        onMouseLeave={() => setHover(-1)}
        // A click in the tree keeps focus in the filter, so the arrow keys and typing keep working.
        onMouseDown={e => {
          const target = e.target as HTMLElement;
          const onRow = !!target.closest('[role="option"]');
          if (e.button !== 0 || (!onRow && target.closest('input, button, [role="combobox"]')))
            return;
          if (
            target.clientWidth &&
            e.clientX >= target.getBoundingClientRect().left + target.clientWidth
          ) {
            return;
          }
          e.preventDefault();
          filterRef.current?.focus({ preventScroll: true });
        }}
      >
        <TreeHeader
          icon={<KubeClusterIcon size={16} />}
          name={cluster?.name ?? 'Cluster'}
          address={cluster?.serverUrl}
          canCollapse={hasOpen}
          onCollapseAll={() => useKubeTreeStore.getState().collapseAll(clusterId)}
        />
        <div className="border-border flex h-(--header-height) shrink-0 items-center gap-2 border-b px-2">
          <div className="min-w-0 flex-1">
            <Input
              ref={filterRef}
              size="sm"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={`Filter ${cluster?.name ?? 'cluster'}…`}
              aria-label="Filter this cluster"
              leftIcon={<Search size={12} />}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="w-44 shrink-0">
            <Select
              size="sm"
              aria-label="Namespace"
              value={scopeValue}
              onChange={e =>
                setScope(clusterId, e.target.value === ALL_NAMESPACES ? undefined : e.target.value)
              }
              options={namespaceOptions}
            />
          </div>
        </div>
        <VirtualTree
          role="listbox"
          ariaLabel="Resources"
          rows={rows}
          getRowId={row => row.key}
          estimateRowSize={() => 30}
          scrollToIndex={highlightedRow ? highlight : undefined}
          className="min-h-0 flex-1 overflow-y-auto p-1"
          emptyState={
            <div className="text-text-muted p-6 text-center text-xs">
              {error ||
                (!resources
                  ? 'Reading what this cluster serves…'
                  : query
                    ? `Nothing here matches “${query.trim()}”. Open a kind to search its objects.`
                    : 'This cluster serves nothing this account may list.')}
            </div>
          }
          renderRow={(row, index) => (
            <LauncherRowView
              row={row}
              id={rowId(tab.id, index)}
              active={index === highlight}
              hovered={index === hover}
              onHover={() => setHover(index)}
              onSelect={() => {
                setHighlight(index);
                // A folder opens or closes on a single click; objects wait for a double click.
                if (row.expandable) toggle(row, nodes.get(row.key));
              }}
              onActivate={() => activate(row)}
              onContextMenu={e => openMenu(e, row, index)}
            />
          )}
        />
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize tree and details"
        className="hover:bg-accent active:bg-accent z-20 mx-[-2px] w-[4px] shrink-0 cursor-col-resize bg-transparent transition-colors delay-150 duration-200"
        tabIndex={0}
        aria-valuenow={Math.round(split * 100)}
        aria-valuemin={MIN_SPLIT * 100}
        aria-valuemax={MAX_SPLIT * 100}
        onPointerDown={e => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.focus();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={dividerMove}
        onKeyDown={dividerKey}
      />

      <div className="selectable min-w-0 overflow-y-auto p-4" style={{ flex: `${1 - split} 1 0%` }}>
        {selected ? (
          <ErrorBoundary key={highlightedRow?.key}>
            <KubeDetailPane clusterId={clusterId} node={selected} />
          </ErrorBoundary>
        ) : (
          <div className="text-text-muted p-6 text-center text-xs">
            Select an item to see its details.
          </div>
        )}
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}
