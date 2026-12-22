import { ArrowLeft, ArrowRight } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import { useCloudDocuments, useCloudHasLoaded } from '@host/renderer/cloudDocuments';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import { NotebookBreadcrumbs } from '@ext/notebook/renderer/NotebookBreadcrumbs';
import { findBackTarget, findForwardTarget } from '@ext/notebook/renderer/notebookNavHistory';
import { navigateNotebookHistory } from '@ext/notebook/renderer/notebookPageActions';
import { getKnownPageTitle } from '@ext/notebook/renderer/notebookPageTitleCache';
import type { OpenPageOptions } from '@ext/notebook/renderer/pageBlockNode';

export interface NotebookNavBarProps {
  tabId: string;
  onNavigatePage?: (pageId: string, options?: OpenPageOptions) => void;
}

export function NotebookNavBar({ tabId, onNavigatePage }: NotebookNavBarProps) {
  const history = useNotebookStore(s => s.navHistory[tabId]);
  const documents = useCloudDocuments();
  const cloudHasLoaded = useCloudHasLoaded();

  const isAvailable = (docId: string) => !cloudHasLoaded || documents.some(doc => doc.id === docId);

  const backTarget = findBackTarget(history, isAvailable);
  const forwardTarget = findForwardTarget(history, isAvailable);

  const resolveTitle = (docId: string | undefined): string | undefined => {
    if (!docId) return undefined;
    const raw = documents.find(doc => doc.id === docId)?.name ?? getKnownPageTitle(docId);
    const trimmed = raw?.trim();
    return trimmed || 'Untitled';
  };

  const backTitle = resolveTitle(backTarget?.entry.docId);
  const forwardTitle = resolveTitle(forwardTarget?.entry.docId);

  return (
    <div className="notebook-nav-bar" data-testid="notebook-nav-bar">
      <div className="notebook-nav-controls" role="group" aria-label="Page history">
        <Button
          type="button"
          variant="icon"
          size="sm"
          data-testid="notebook-nav-back"
          aria-label="Go back"
          title={backTitle ? `Back to ${backTitle}` : 'Back'}
          disabled={!backTarget}
          className="notebook-nav-btn"
          onClick={() => {
            void navigateNotebookHistory(tabId, 'back');
          }}
        >
          <ArrowLeft size={14} aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="icon"
          size="sm"
          data-testid="notebook-nav-forward"
          aria-label="Go forward"
          title={forwardTitle ? `Forward to ${forwardTitle}` : 'Forward'}
          disabled={!forwardTarget}
          className="notebook-nav-btn"
          onClick={() => {
            void navigateNotebookHistory(tabId, 'forward');
          }}
        >
          <ArrowRight size={14} aria-hidden="true" />
        </Button>
      </div>
      <NotebookBreadcrumbs tabId={tabId} onNavigatePage={onNavigatePage} />
    </div>
  );
}
