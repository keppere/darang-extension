import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { AlertTriangle, ArrowUpRight, ChevronRight, FileSymlink, FileText } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import {
  useCloudDocumentById,
  useCloudHasLoaded,
  useHostTabsSummary
} from '@host/renderer/cloudDocuments';
import { useNotebookStore } from '@ext/notebook/renderer/notebook.store';
import {
  isPageRefNodeTypeName,
  type ChildPageMeta,
  type OpenPageOptions
} from '@ext/notebook/renderer/pageBlockNode';
import {
  getKnownPageTitle,
  recordKnownPageTitle,
  subscribeKnownPageTitles
} from '@ext/notebook/renderer/notebookPageTitleCache';
import { notebookTabDocId } from '@ext/notebook/renderer/notebookTabRef';

interface PageBlockViewOptions {
  onOpenChildPage?: (pageId: string, options?: OpenPageOptions) => void;
  onOpenPageLink?: (pageId: string, options?: OpenPageOptions) => void;
  resolveChildPageMeta?: (pageId: string) => ChildPageMeta | undefined;
}

export function PageBlockView({ node, editor, getPos, selected, extension }: NodeViewProps) {
  const isPageLink = node.type.name === 'pageLink';
  const pageId = typeof node.attrs.pageId === 'string' ? node.attrs.pageId : '';
  const fallbackTitle =
    typeof node.attrs.title === 'string' && node.attrs.title.length > 0
      ? node.attrs.title
      : 'Untitled';
  const blockTextColor =
    typeof node.attrs.blockTextColor === 'string' ? node.attrs.blockTextColor : undefined;
  const blockBackground =
    typeof node.attrs.blockBackground === 'string' ? node.attrs.blockBackground : undefined;

  const openTab = useHostTabsSummary(tabs => tabs.find(t => notebookTabDocId(t) === pageId));
  const openDocTitle = useNotebookStore(s =>
    openTab?.id ? s.notebooks[openTab.id]?.title : undefined
  );
  const openTabLoadError = useNotebookStore(s =>
    openTab?.id ? s.loadErrors[openTab.id] : undefined
  );
  const cloudDoc = useCloudDocumentById(pageId);
  const cloudHasLoaded = useCloudHasLoaded();
  const cachedTitle = useSyncExternalStore(
    subscribeKnownPageTitles,
    () => (pageId ? getKnownPageTitle(pageId) : undefined),
    () => undefined
  );

  const opts = extension.options as PageBlockViewOptions;
  const externalMeta = opts.resolveChildPageMeta?.(pageId);

  const isMissing =
    externalMeta?.missing !== undefined
      ? externalMeta.missing
      : cloudHasLoaded && !cloudDoc && (!openTab || Boolean(openTabLoadError));

  const liveSourceTitle =
    openDocTitle !== undefined
      ? openDocTitle
      : (openTab?.title ?? cloudDoc?.name ?? externalMeta?.title);

  useEffect(() => {
    if (isMissing || !pageId || liveSourceTitle === undefined) return;
    const normalized = liveSourceTitle.trim();
    if (normalized) {
      recordKnownPageTitle(pageId, normalized);
    }
  }, [isMissing, pageId, liveSourceTitle]);

  const rawTitle = isMissing
    ? (openTab?.title ?? externalMeta?.title ?? cachedTitle ?? fallbackTitle)
    : (liveSourceTitle ?? cachedTitle ?? fallbackTitle);
  const liveTitle = rawTitle.trim() || 'Untitled';

  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
  const [removing, setRemoving] = useState(false);

  const handleRowPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    pointerDownRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleRowClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const start = pointerDownRef.current;
    pointerDownRef.current = null;
    if (start) {
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (dx * dx + dy * dy >= 16) return;
    }

    e.preventDefault();
    e.stopPropagation();

    if (e.altKey) {
      const pos = getPos();
      if (typeof pos === 'number' && !editor.isDestroyed) {
        editor.commands.setNodeSelection(pos);
        editor.view.focus();
      }
      return;
    }

    if (isMissing || !pageId) return;
    const openOptions = e.ctrlKey || e.metaKey ? { newTab: true } : undefined;
    if (isPageLink) {
      if (openOptions) opts.onOpenPageLink?.(pageId, openOptions);
      else opts.onOpenPageLink?.(pageId);
    } else {
      if (openOptions) opts.onOpenChildPage?.(pageId, openOptions);
      else opts.onOpenChildPage?.(pageId);
    }
  };

  const handleRemoveMissing = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (removing || editor.isDestroyed) return;
    const pos = getPos();
    if (typeof pos !== 'number') return;
    setRemoving(true);
    const { state } = editor;
    const target = state.doc.nodeAt(pos);
    if (isPageRefNodeTypeName(target?.type.name)) {
      editor.view.dispatch(state.tr.delete(pos, pos + target.nodeSize).scrollIntoView());
      editor.view.focus();
    }
  };

  return (
    <NodeViewWrapper
      as="div"
      data-type={isPageLink ? 'page-link' : 'page-block'}
      data-page-id={pageId}
      data-page-title={liveTitle}
      data-missing={isMissing ? 'true' : undefined}
      data-selected={selected ? 'true' : undefined}
      data-note-block-color={blockTextColor}
      data-note-block-bg={blockBackground}
      data-testid={isPageLink ? 'notebook-page-link' : 'notebook-page-block'}
      className={`notebook-page-block ${isPageLink ? 'is-page-link' : ''} ${selected ? 'is-selected' : ''} ${isMissing ? 'is-missing' : ''}`}
      contentEditable={false}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        draggable={false}
        data-testid={isPageLink ? 'notebook-page-link-open' : 'notebook-page-block-link'}
        aria-label={
          isMissing
            ? `Missing page: ${liveTitle}`
            : isPageLink
              ? `Open linked page ${liveTitle}`
              : `Open page ${liveTitle}`
        }
        className="notebook-page-block-btn"
        onPointerDown={handleRowPointerDown}
        onDragStart={e => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={handleRowClick}
      >
        <span className="notebook-page-block-icon" aria-hidden="true">
          {isMissing ? (
            <AlertTriangle size={15} />
          ) : isPageLink ? (
            <FileSymlink size={15} />
          ) : (
            <FileText size={15} />
          )}
        </span>
        <span className="notebook-page-block-title">{liveTitle}</span>
        {isMissing ? (
          <span
            className="notebook-page-block-missing-tag"
            data-testid={isPageLink ? 'page-link-missing' : 'page-block-missing'}
          >
            Page not found
          </span>
        ) : isPageLink ? (
          <ArrowUpRight size={14} className="notebook-page-link-arrow" aria-hidden="true" />
        ) : (
          <ChevronRight size={14} className="notebook-page-block-chevron" aria-hidden="true" />
        )}
      </Button>
      {isMissing && editor.isEditable && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid={isPageLink ? 'page-link-remove' : 'page-block-remove'}
          className="notebook-page-block-remove"
          onMouseDown={e => e.stopPropagation()}
          onClick={handleRemoveMissing}
        >
          Remove
        </Button>
      )}
    </NodeViewWrapper>
  );
}
