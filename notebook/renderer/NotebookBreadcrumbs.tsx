import { Fragment, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button, ContextMenu, type MenuItem } from '@host/renderer/ui';
import {
  getHostTabs,
  useCloudDocuments,
  useHostTab,
  useHostTabsSummary
} from '@host/renderer/cloudDocuments';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import {
  buildNotebookPageGraph,
  collapseBreadcrumbs,
  extractPageIdsFromDoc,
  getBreadcrumbs,
  type NotebookPageBreadcrumb
} from '@ext/notebook/renderer/notebookPages';
import { openLinkedPageFromTab } from '@ext/notebook/renderer/notebookPageActions';
import type { OpenPageOptions } from '@ext/notebook/renderer/pageBlockNode';
import { isNotebookHostTab, notebookTabDocId } from '@ext/notebook/renderer/notebookTabRef';

export interface NotebookBreadcrumbsProps {
  tabId: string;
  onNavigatePage?: (pageId: string, options?: OpenPageOptions) => void;
}

type TabSummaryEntry = [docId: string, title: string, viaParentDocId: string];
type OpenNotebookSummaryEntry = [docId: string, title: string, pageIds: string[]];

export function NotebookBreadcrumbs({ tabId, onNavigatePage }: NotebookBreadcrumbsProps) {
  const currentTab = useHostTab(tabId);
  const currentDocId = notebookTabDocId(currentTab);
  const currentViaParentDocId = currentTab?.viaParentDocId;
  const tabsSummaryKey = useHostTabsSummary(tabs => {
    const self = tabs.find(t => t.id === tabId);
    if (!notebookTabDocId(self)) return '';
    const entries: TabSummaryEntry[] = [];
    for (const tab of tabs) {
      if (!isNotebookHostTab(tab)) continue;
      const docId = notebookTabDocId(tab);
      if (!docId) continue;
      entries.push([docId, tab.title ?? '', tab.viaParentDocId ?? '']);
    }
    return JSON.stringify(entries);
  });
  const documents = useCloudDocuments();
  const openNotebooksKey = useNotebookStore(s => {
    if (!currentDocId) return '';
    const tabs = getHostTabs();
    const entries: OpenNotebookSummaryEntry[] = [];
    for (const tab of tabs) {
      if (!isNotebookHostTab(tab)) continue;
      const docId = notebookTabDocId(tab);
      if (!docId) continue;
      const nb = s.notebooks[tab.id];
      if (!nb) continue;
      entries.push([docId, nb.title, extractPageIdsFromDoc(nb.doc)]);
    }
    return JSON.stringify(entries);
  });
  const [overflowMenu, setOverflowMenu] = useState<{
    x: number;
    y: number;
    items: NotebookPageBreadcrumb[];
  } | null>(null);

  const ancestors = useMemo(() => {
    if (!currentDocId) return [];

    const openPageIdsByDocId = new Map<string, readonly string[]>();
    const liveTitlesByDocId = new Map<string, string>();
    const preferredParentsByDocId = new Map<string, string>();

    if (tabsSummaryKey) {
      for (const [docId, title, viaParentDocId] of JSON.parse(
        tabsSummaryKey
      ) as TabSummaryEntry[]) {
        if (title) liveTitlesByDocId.set(docId, title);
        if (viaParentDocId) preferredParentsByDocId.set(docId, viaParentDocId);
      }
    }
    if (currentViaParentDocId) {
      preferredParentsByDocId.set(currentDocId, currentViaParentDocId);
    }

    if (openNotebooksKey) {
      for (const [docId, title, pageIds] of JSON.parse(
        openNotebooksKey
      ) as OpenNotebookSummaryEntry[]) {
        openPageIdsByDocId.set(docId, pageIds);
        liveTitlesByDocId.set(docId, title);
      }
    }

    const graph = buildNotebookPageGraph(documents, openPageIdsByDocId);
    return getBreadcrumbs(currentDocId, graph, preferredParentsByDocId, liveTitlesByDocId);
  }, [currentDocId, currentViaParentDocId, documents, tabsSummaryKey, openNotebooksKey]);

  if (ancestors.length === 0) return null;

  const { collapsed, leading, middle, trailing } = collapseBreadcrumbs(ancestors);

  const navigate = (pageId: string, newTab = false) => {
    if (onNavigatePage) {
      if (newTab) onNavigatePage(pageId, { newTab: true });
      else onNavigatePage(pageId);
      return;
    }
    void openLinkedPageFromTab(tabId, pageId, { recordViaParent: false, newTab });
  };

  const overflowMenuItems: MenuItem[] =
    overflowMenu?.items.map(item => ({
      label: item.title,
      onClick: () => navigate(item.id)
    })) ?? [];

  return (
    <nav
      aria-label="Page breadcrumbs"
      data-testid="notebook-breadcrumbs"
      className="notebook-breadcrumbs"
    >
      {leading.map((item, idx) => (
        <Fragment key={item.id}>
          {idx > 0 && (
            <ChevronRight size={12} className="notebook-breadcrumb-sep" aria-hidden="true" />
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid={`breadcrumb-item-${item.id}`}
            className="notebook-breadcrumb-btn"
            onClick={e => navigate(item.id, e.ctrlKey || e.metaKey)}
            title={item.title}
          >
            <span className="truncate">{item.title}</span>
          </Button>
        </Fragment>
      ))}

      {collapsed && (
        <>
          <ChevronRight size={12} className="notebook-breadcrumb-sep" aria-hidden="true" />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="notebook-breadcrumbs-overflow"
            aria-label="Show collapsed ancestor pages"
            aria-expanded={overflowMenu !== null}
            className="notebook-breadcrumb-btn notebook-breadcrumb-overflow"
            onClick={e => {
              const rect = e.currentTarget.getBoundingClientRect();
              setOverflowMenu({ x: rect.left, y: rect.bottom + 4, items: middle });
            }}
          >
            …
          </Button>
          {trailing.map(item => (
            <Fragment key={item.id}>
              <ChevronRight size={12} className="notebook-breadcrumb-sep" aria-hidden="true" />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid={`breadcrumb-item-${item.id}`}
                className="notebook-breadcrumb-btn"
                onClick={e => navigate(item.id, e.ctrlKey || e.metaKey)}
                title={item.title}
              >
                <span className="truncate">{item.title}</span>
              </Button>
            </Fragment>
          ))}
        </>
      )}

      {overflowMenu && (
        <ContextMenu
          x={overflowMenu.x}
          y={overflowMenu.y}
          items={overflowMenuItems}
          onClose={() => setOverflowMenu(null)}
        />
      )}
    </nav>
  );
}
