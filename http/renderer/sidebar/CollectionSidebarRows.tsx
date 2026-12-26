import { useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, CircleHelp, Folder, FolderOpen, X } from 'lucide-react';
import type { SidebarSectionRowsProps, SidebarSectionTab } from '@host/renderer/sidebarSections';
import { closeTabs } from '@host/renderer/tabs';
import { Button, ContextMenu, VirtualTree, type MenuItem } from '@host/renderer/ui';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import { ancestorIds, findRequest } from '@ext/http/shared/collectionEdits';
import { sidebarTreeRows, type CollectionTreeRow } from '@ext/http/shared/collectionTree';
import { methodLabelOf } from '@ext/http/shared/socketRequest';
import { useCollectionsStore } from '../collections/collections.store';
import { collectionMenu } from '../collections/collectionMenu';
import { openRequestTab, REQUEST_TAB, showInCollection } from '../collections/collectionTabs';
import {
  EMPTY_SIDEBAR_VIEW,
  foldInSidebar,
  useCollectionView
} from '../collections/collectionViews.store';
import { closeInSidebar, hideRequest } from './sidebarTree';
import { MethodLabel } from '../collections/MethodLabel';
import { OwnEnvironmentMark } from '../collections/OwnEnvironmentMark';
import { HISTORY_TAB } from '../history/openHistoryTab';
import { MOCK_TAB } from '../mock/mockTabs';

const ROW_PX = 28;
const INDENT_PX = 12;
/** More rows than this are drawn as they come into view, in a box that scrolls. */
const MAX_PLAIN_ROWS = 200;

/** What a tab is, without the name of the collection it is listed under. */
function shortLabel({ extension }: SidebarSectionTab): string | undefined {
  switch (extension?.kind) {
    case COLLECTION_TYPE:
      return 'Requests';
    case HISTORY_TAB:
      return 'History';
    case MOCK_TAB:
      return 'Mock Server';
    default:
      return undefined;
  }
}

const requestIdOf = ({ extension }: SidebarSectionTab): string | undefined =>
  extension?.kind === REQUEST_TAB ? extension.payload.requestId : undefined;

function RowIcon({ row: { item, isExpanded } }: { row: CollectionTreeRow }) {
  if (item.kind === 'request') return <MethodLabel method={methodLabelOf(item.request)} />;
  const Icon = item.kind === 'unsupported' ? CircleHelp : isExpanded ? FolderOpen : Folder;
  const Chevron = isExpanded ? ChevronDown : ChevronRight;
  return (
    <span className="text-text-secondary flex shrink-0 items-center gap-1" aria-hidden="true">
      {item.kind === 'folder' && <Chevron size={12} />}
      <Icon size={13} />
    </span>
  );
}

interface TreeRowProps {
  collectionId: string;
  row: CollectionTreeRow;
  /** Of the request's tab, once it was looked at. */
  tabId?: string;
  isActive: boolean;
  onOpenMenu: (menu: { x: number; y: number; items: MenuItem[] }) => void;
}

function TreeRow({ collectionId, row, tabId, isActive, onOpenMenu }: TreeRowProps) {
  const { item, depth, isExpanded } = row;
  const handleClick = () => {
    if (item.kind === 'request') openRequestTab(collectionId, item.id);
    else if (item.kind === 'folder') foldInSidebar(collectionId, [item.id], isExpanded);
    else showInCollection(collectionId, item.id);
  };
  const close = () => {
    if (item.kind !== 'request') closeInSidebar(collectionId, item.id);
    else if (tabId === undefined) hideRequest(collectionId, item.id);
    // It leaves the sidebar with its tab, which the user can still keep.
    else void closeTabs([tabId]);
  };
  const look = isActive
    ? 'bg-chrome-accent-subtle text-text-primary font-medium'
    : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary';
  return (
    <div
      data-testid="http-sidebar-row"
      className={`group flex min-h-7 items-center rounded-md pr-1.5 text-base ${look}`}
      onContextMenu={event => {
        event.preventDefault();
        event.stopPropagation();
        onOpenMenu({
          x: event.clientX,
          y: event.clientY,
          items: collectionMenu(collectionId, item)
        });
      }}
    >
      <div
        role="button"
        tabIndex={0}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 self-stretch"
        style={{ paddingLeft: depth * INDENT_PX + 6 }}
        title={item.name}
        aria-expanded={item.kind === 'folder' ? isExpanded : undefined}
        aria-current={isActive || undefined}
        onClick={handleClick}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          handleClick();
        }}
      >
        <RowIcon row={row} />
        <span className="min-w-0 flex-1 truncate">{item.name}</span>
        <OwnEnvironmentMark item={item} />
      </div>
      <Button
        variant="icon"
        size="sm"
        className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
        title={item.kind === 'request' ? 'Close tab' : 'Close folder and its tabs'}
        aria-label={`Close ${item.name}`}
        onClick={close}
      >
        <X size={12} />
      </Button>
    </div>
  );
}

/**
 * What a collection's section lists: its Requests tab, the requests in folders that are open or were shown here, and the
 * other tabs. A shown request reads as an open one, and gets its tab on the first click.
 */
export function CollectionSidebarRows({
  id: collectionId,
  tabs,
  activeTabId,
  renderTabRow
}: SidebarSectionRowsProps) {
  const collection = useCollectionsStore(s => s.open[collectionId]?.collection);
  const { sidebar = EMPTY_SIDEBAR_VIEW } = useCollectionView(collectionId);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] }>();
  const tabOfRequest = useMemo(
    () =>
      new Map(
        tabs.flatMap(tab => {
          const requestId = requestIdOf(tab);
          return requestId === undefined ? [] : [[requestId, tab.id] as const];
        })
      ),
    [tabs]
  );
  const rows = useMemo(
    () => (collection ? sidebarTreeRows(collection, sidebar, new Set(tabOfRequest.keys())) : []),
    [collection, sidebar, tabOfRequest]
  );
  const listedIds = new Set(rows.map(({ item }) => item.id));
  /** Also in a folder that is folded. */
  const isListed = (tab: SidebarSectionTab) => {
    const requestId = requestIdOf(tab);
    if (!collection || requestId === undefined) return false;
    return [requestId, ...ancestorIds(collection, requestId)].some(id => listedIds.has(id));
  };
  const tabRow = (tab: SidebarSectionTab): ReactNode => {
    const request = collection && findRequest(collection, requestIdOf(tab) ?? '')?.request;
    return renderTabRow(tab.id, {
      label: shortLabel(tab),
      icon: request && <MethodLabel method={methodLabelOf(request)} />
    });
  };
  const treeRow = (row: CollectionTreeRow) => {
    const tabId = tabOfRequest.get(row.item.id);
    return (
      <TreeRow
        key={row.item.id}
        collectionId={collectionId}
        row={row}
        tabId={tabId}
        isActive={tabId !== undefined && tabId === activeTabId}
        onOpenMenu={setMenu}
      />
    );
  };
  const isOwn = ({ extension }: SidebarSectionTab) => extension?.kind === COLLECTION_TYPE;
  return (
    <>
      {tabs.filter(isOwn).map(tabRow)}
      {rows.length > MAX_PLAIN_ROWS ? (
        <VirtualTree
          rows={rows}
          getRowId={row => row.item.id}
          estimateRowSize={() => ROW_PX}
          className="max-h-96 overflow-y-auto"
          renderRow={treeRow}
        />
      ) : (
        rows.map(treeRow)
      )}
      {tabs.filter(tab => !isOwn(tab) && !isListed(tab)).map(tabRow)}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(undefined)} />
      )}
    </>
  );
}
