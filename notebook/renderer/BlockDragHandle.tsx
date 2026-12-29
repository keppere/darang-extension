import { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { defaultComputePositionConfig } from '@tiptap/extension-drag-handle';
import { DragHandle, type DragHandleProps } from '@tiptap/extension-drag-handle-react';
import {
  CheckSquare,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  Quote,
  Type
} from 'lucide-react';
import { CopyIcon, GripIcon, PlusIcon, TrashIcon } from '@host/renderer/icons';
import { Button, ContextMenu, type MenuItem } from '@host/renderer/ui';
import { getHostCloudDocuments } from '@host/renderer/cloudDocuments';
import { deleteLinkedPagePermanently } from '@ext/notebook/renderer/notebookPageActions';
import {
  canTurnBlockInto,
  deleteBlockAt,
  duplicateBlockAt,
  insertEmptyBlockAndOpenSlashMenu,
  resolveActiveTopLevelBlock,
  resolveTopLevelBlock,
  turnBlockInto,
  type BlockTarget,
  type BlockTurnIntoKind
} from '@ext/notebook/renderer/blockActions';
import { takeDropsBesideText } from '@ext/notebook/renderer/dropsBesideText';
import { buildBlockColorMenuItem } from '@ext/notebook/renderer/NotebookColorPicker';

const DRAG_HANDLE_POSITION_CONFIG: DragHandleProps['computePositionConfig'] = {
  ...defaultComputePositionConfig,
  placement: 'left-start',
  strategy: 'absolute'
};

interface BlockMenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

const TURN_INTO_DEFINITIONS: Array<{
  kind: BlockTurnIntoKind;
  label: string;
  icon: React.ReactNode;
}> = [
  { kind: 'paragraph', label: 'Text', icon: <Type size={13} /> },
  { kind: 'h1', label: 'Heading 1', icon: <Heading1 size={13} /> },
  { kind: 'h2', label: 'Heading 2', icon: <Heading2 size={13} /> },
  { kind: 'h3', label: 'Heading 3', icon: <Heading3 size={13} /> },
  { kind: 'bulletList', label: 'Bulleted list', icon: <List size={13} /> },
  { kind: 'orderedList', label: 'Numbered list', icon: <ListOrdered size={13} /> },
  { kind: 'taskList', label: 'To-do list', icon: <CheckSquare size={13} /> },
  { kind: 'blockquote', label: 'Quote', icon: <Quote size={13} /> },
  { kind: 'codeBlock', label: 'Code block', icon: <Code2 size={13} /> }
];

function applyPortalVisible(gutterEl: HTMLDivElement | null, visible: boolean): void {
  const portal = gutterEl?.parentElement;
  if (!portal) return;
  portal.dataset.gutterVisible = visible ? 'true' : 'false';
}

function applyPortalDraggable(gutterEl: HTMLDivElement | null, draggable: boolean): void {
  const portal = gutterEl?.parentElement;
  if (!portal) return;
  portal.draggable = draggable;
}

function syncPortalPosition(
  editor: Editor,
  gutterEl: HTMLDivElement | null,
  block: BlockTarget
): void {
  const portal = gutterEl?.parentElement;
  if (!portal) return;
  const dom = editor.view.nodeDOM(block.pos);
  const offsetParent = portal.offsetParent;
  if (!(dom instanceof HTMLElement) || !(offsetParent instanceof HTMLElement)) return;
  const domRect = dom.getBoundingClientRect();
  const parentRect = offsetParent.getBoundingClientRect();
  const portalWidth = portal.getBoundingClientRect().width || 42;
  portal.style.position = 'absolute';
  portal.style.left = `${domRect.left - parentRect.left - portalWidth}px`;
  portal.style.top = `${domRect.top - parentRect.top}px`;
}

function buildBlockMenuItems(
  editor: Editor,
  blockNode: ProseMirrorNode,
  resolveTargetPos: () => number | null,
  allowTurnInto: boolean,
  onRunAction: (action: () => void) => void
): MenuItem[] {
  const runAtResolvedPos = (fn: (pos: number) => void) => {
    const pos = resolveTargetPos();
    if (pos === null) return;
    onRunAction(() => fn(pos));
  };

  if (blockNode.type.name === 'pageLink') {
    return [
      {
        label: 'Delete',
        icon: <TrashIcon width={13} height={13} />,
        danger: true,
        onClick: () => runAtResolvedPos(pos => deleteBlockAt(editor, pos))
      },
      {
        label: 'Duplicate',
        icon: <CopyIcon width={13} height={13} />,
        onClick: () => runAtResolvedPos(pos => duplicateBlockAt(editor, pos))
      },
      { divider: true },
      buildBlockColorMenuItem(editor, blockNode, resolveTargetPos, onRunAction)
    ];
  }

  if (blockNode.type.name === 'pageBlock') {
    const pageId = typeof blockNode.attrs.pageId === 'string' ? blockNode.attrs.pageId : '';
    const hasTargetDoc = Boolean(pageId && getHostCloudDocuments().some(d => d.id === pageId));
    const items: MenuItem[] = [
      {
        label: 'Delete',
        icon: <TrashIcon width={13} height={13} />,
        danger: true,
        onClick: () => runAtResolvedPos(pos => deleteBlockAt(editor, pos))
      }
    ];
    if (hasTargetDoc) {
      items.push({
        label: 'Delete page permanently',
        icon: <TrashIcon width={13} height={13} />,
        danger: true,
        onClick: () =>
          runAtResolvedPos(pos => {
            void deleteLinkedPagePermanently(editor, pos, pageId);
          })
      });
    }
    items.push(
      { divider: true },
      buildBlockColorMenuItem(editor, blockNode, resolveTargetPos, onRunAction)
    );
    return items;
  }

  return [
    {
      label: 'Delete',
      icon: <TrashIcon width={13} height={13} />,
      danger: true,
      onClick: () => runAtResolvedPos(pos => deleteBlockAt(editor, pos))
    },
    {
      label: 'Duplicate',
      icon: <CopyIcon width={13} height={13} />,
      onClick: () => runAtResolvedPos(pos => duplicateBlockAt(editor, pos))
    },
    { divider: true },
    {
      label: 'Turn into',
      disabled: !allowTurnInto,
      children: TURN_INTO_DEFINITIONS.map(def => ({
        label: def.label,
        icon: def.icon,
        onClick: () => runAtResolvedPos(pos => turnBlockInto(editor, pos, def.kind))
      }))
    },
    buildBlockColorMenuItem(editor, blockNode, resolveTargetPos, onRunAction)
  ];
}

interface MenuTargetSnapshot {
  doc: ProseMirrorNode;
  pos: number;
  node: ProseMirrorNode;
}

function mapBlockTargetAcrossTransaction(
  editor: Editor,
  current: BlockTarget | null,
  mapping: { mapResult: (pos: number) => { deleted: boolean; pos: number } }
): BlockTarget | null {
  if (!current) return null;
  const mapped = mapping.mapResult(current.pos);
  if (mapped.deleted) return null;
  const normalized = resolveTopLevelBlock(editor.state.doc, mapped.pos);
  return normalized && normalized.node.type === current.node.type ? normalized : null;
}

function resolveMenuTargetPosition(
  editor: Editor,
  menuOpen: boolean,
  target: MenuTargetSnapshot | null
): number | null {
  if (!menuOpen || editor.isDestroyed || !target || editor.state.doc !== target.doc) return null;
  const resolved = resolveTopLevelBlock(editor.state.doc, target.pos);
  if (!resolved || !resolved.node.eq(target.node)) return null;
  return resolved.pos;
}

interface BlockGutterControlsProps {
  gutterId?: string;
  gutterRef: React.RefObject<HTMLDivElement | null>;
  gripBtnRef: React.RefObject<HTMLButtonElement | null>;
  menuOpenRef: React.RefObject<boolean>;
  didDragRef: React.RefObject<boolean>;
  menuOpen: boolean;
  onFocusCapture: () => void;
  onBlur: (e: React.FocusEvent<HTMLDivElement>) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onAddBelow: () => void;
  onGripClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
}

function BlockGutterControls({
  gutterId,
  gutterRef,
  gripBtnRef,
  menuOpenRef,
  didDragRef,
  menuOpen,
  onFocusCapture,
  onBlur,
  onKeyDown,
  onAddBelow,
  onGripClick
}: BlockGutterControlsProps) {
  return (
    <div
      id={gutterId}
      ref={gutterRef}
      tabIndex={-1}
      aria-label="Block gutter controls (Tab for actions, Enter or Escape to return to editor)"
      className="notebook-block-gutter outline-none"
      onFocusCapture={onFocusCapture}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
    >
      <Button
        type="button"
        variant="icon"
        size="sm"
        draggable={false}
        data-testid="notebook-block-add"
        aria-label="Add block below"
        title="Click to add a block below"
        className="notebook-gutter-btn"
        onMouseDown={e => {
          applyPortalDraggable(gutterRef.current, false);
          e.stopPropagation();
        }}
        onMouseUp={() => {
          if (!menuOpenRef.current) applyPortalDraggable(gutterRef.current, true);
        }}
        onDragStart={e => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={onAddBelow}
      >
        <PlusIcon width={14} height={14} />
      </Button>
      <Button
        ref={gripBtnRef}
        type="button"
        variant="icon"
        size="sm"
        data-testid="notebook-drag-handle"
        aria-label="Drag to reorder or click for block menu"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title="Drag to move · Click for menu"
        className="notebook-drag-handle"
        onMouseDown={() => {
          didDragRef.current = false;
          if (!menuOpenRef.current) applyPortalDraggable(gutterRef.current, true);
        }}
        onClick={onGripClick}
      >
        <GripIcon width={14} height={14} />
      </Button>
    </div>
  );
}

export interface BlockDragHandleProps {
  editor: Editor | null;
  gutterId?: string;
  scrollerEl?: HTMLElement | null;
}

export function BlockDragHandle({ editor, gutterId, scrollerEl = null }: BlockDragHandleProps) {
  if (!editor) return null;
  return <BlockDragHandleInner editor={editor} gutterId={gutterId} scrollerEl={scrollerEl} />;
}

function useDragHandleTransactionSync(
  editor: Editor,
  refs: {
    gutterRef: React.RefObject<HTMLDivElement | null>;
    targetBlockRef: React.RefObject<BlockTarget | null>;
    menuTargetRef: React.RefObject<MenuTargetSnapshot | null>;
    menuOpenRef: React.RefObject<boolean>;
    actionRanRef: React.RefObject<boolean>;
  },
  setMenuState: React.Dispatch<React.SetStateAction<BlockMenuState | null>>
) {
  useEffect(() => {
    const handleTransaction = ({
      transaction
    }: {
      transaction: {
        docChanged: boolean;
        mapping: { mapResult: (pos: number) => { deleted: boolean; pos: number } };
      };
    }) => {
      if (!transaction.docChanged) return;
      if (refs.menuOpenRef.current) {
        if (refs.actionRanRef.current) return;
        refs.actionRanRef.current = false;
        refs.menuOpenRef.current = false;
        refs.menuTargetRef.current = null;
        setMenuState(null);
        if (!editor.isDestroyed) {
          editor.view.dispatch(editor.state.tr.setMeta('lockDragHandle', false));
          applyPortalDraggable(refs.gutterRef.current, true);
        }
        return;
      }
      refs.targetBlockRef.current = mapBlockTargetAcrossTransaction(
        editor,
        refs.targetBlockRef.current,
        transaction.mapping
      );
    };
    editor.on('transaction', handleTransaction);
    return () => {
      editor.off('transaction', handleTransaction);
    };
  }, [editor, refs, setMenuState]);
}

function BlockDragHandleInner({
  editor,
  gutterId,
  scrollerEl
}: {
  editor: Editor;
  gutterId?: string;
  scrollerEl: HTMLElement | null;
}) {
  useEffect(
    () => (scrollerEl ? takeDropsBesideText(editor, scrollerEl) : undefined),
    [editor, scrollerEl]
  );
  const gutterRef = useRef<HTMLDivElement>(null);
  const gripBtnRef = useRef<HTMLButtonElement>(null);
  const targetBlockRef = useRef<BlockTarget | null>(null);
  const menuTargetRef = useRef<MenuTargetSnapshot | null>(null);
  const didDragRef = useRef(false);
  const actionRanRef = useRef(false);
  const [menuState, setMenuState] = useState<BlockMenuState | null>(null);
  const menuOpenRef = useRef(false);

  useEffect(() => {
    menuOpenRef.current = menuState !== null;
    if (menuState !== null) {
      applyPortalVisible(gutterRef.current, true);
    }
  }, [menuState]);

  useDragHandleTransactionSync(
    editor,
    { gutterRef, targetBlockRef, menuTargetRef, menuOpenRef, actionRanRef },
    setMenuState
  );

  const resolveCurrentTarget = useCallback((): BlockTarget | null => {
    if (editor.isDestroyed) return null;
    if (targetBlockRef.current) {
      const normalized = resolveTopLevelBlock(editor.state.doc, targetBlockRef.current.pos);
      if (normalized) return normalized;
    }
    return resolveActiveTopLevelBlock(editor);
  }, [editor]);

  const handleNodeChange = useCallback<NonNullable<DragHandleProps['onNodeChange']>>(
    ({ node, pos }) => {
      if (editor.isDestroyed) return;
      if (!node || pos < 0) {
        if (!menuOpenRef.current) {
          targetBlockRef.current = null;
          applyPortalVisible(gutterRef.current, false);
        }
        return;
      }
      const normalized = resolveTopLevelBlock(editor.state.doc, pos);
      targetBlockRef.current = normalized ?? { node, pos };
      applyPortalVisible(gutterRef.current, true);
    },
    [editor]
  );

  const handleGutterFocus = useCallback(() => {
    if (editor.isDestroyed) return;
    const block = resolveCurrentTarget();
    if (!block) return;
    targetBlockRef.current = block;
    applyPortalVisible(gutterRef.current, true);
    syncPortalPosition(editor, gutterRef.current, block);
  }, [editor, resolveCurrentTarget]);

  const handleGutterBlur = useCallback((e: React.FocusEvent<HTMLDivElement>) => {
    if (menuOpenRef.current) return;
    if (e.relatedTarget instanceof Node && gutterRef.current?.contains(e.relatedTarget)) return;
    if (!targetBlockRef.current) {
      applyPortalVisible(gutterRef.current, false);
    }
  }, []);

  const handleGutterKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (menuOpenRef.current || editor.isDestroyed) return;
      if (e.key === 'Escape' || (e.key === 'Enter' && e.target === e.currentTarget)) {
        e.preventDefault();
        e.stopPropagation();
        editor.view.focus();
      }
    },
    [editor]
  );

  const handleAddBelow = useCallback(() => {
    if (editor.isDestroyed) return;
    const block = resolveCurrentTarget();
    if (!block) return;
    insertEmptyBlockAndOpenSlashMenu(editor, block.pos);
  }, [editor, resolveCurrentTarget]);

  const handleGripClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (editor.isDestroyed) return;
      if (didDragRef.current) {
        didDragRef.current = false;
        return;
      }
      const block = resolveCurrentTarget();
      if (!block) return;
      const rect = e.currentTarget.getBoundingClientRect();
      actionRanRef.current = false;
      menuOpenRef.current = true;
      menuTargetRef.current = { doc: editor.state.doc, pos: block.pos, node: block.node };
      editor.view.dispatch(editor.state.tr.setMeta('lockDragHandle', true));
      const items = buildBlockMenuItems(
        editor,
        block.node,
        () => resolveMenuTargetPosition(editor, menuOpenRef.current, menuTargetRef.current),
        canTurnBlockInto(block.node),
        action => {
          actionRanRef.current = true;
          action();
        }
      );
      setMenuState({
        x: rect.left,
        y: rect.bottom + 4,
        items
      });
    },
    [editor, resolveCurrentTarget]
  );

  const handleCloseMenu = useCallback(
    (reason?: string) => {
      const ranAction = actionRanRef.current;
      actionRanRef.current = false;
      menuOpenRef.current = false;
      menuTargetRef.current = null;
      setMenuState(null);
      if (!editor.isDestroyed) {
        editor.view.dispatch(editor.state.tr.setMeta('lockDragHandle', false));
        applyPortalDraggable(gutterRef.current, true);
      }
      if (ranAction) {
        requestAnimationFrame(() => {
          if (!editor.isDestroyed && document.activeElement !== editor.view.dom) {
            editor.view.focus();
          }
        });
      } else if (reason === 'escape-key') {
        requestAnimationFrame(() => gripBtnRef.current?.focus());
      }
    },
    [editor]
  );

  return (
    <>
      <DragHandle
        editor={editor}
        computePositionConfig={DRAG_HANDLE_POSITION_CONFIG}
        className="notebook-drag-handle-portal"
        onNodeChange={handleNodeChange}
        onElementDragStart={() => {
          didDragRef.current = true;
          if (menuOpenRef.current) {
            menuOpenRef.current = false;
            menuTargetRef.current = null;
            setMenuState(null);
            editor.view.dispatch(editor.state.tr.setMeta('lockDragHandle', false));
          }
        }}
        onElementDragEnd={() => {
          didDragRef.current = false;
        }}
      >
        <BlockGutterControls
          gutterId={gutterId}
          gutterRef={gutterRef}
          gripBtnRef={gripBtnRef}
          menuOpenRef={menuOpenRef}
          didDragRef={didDragRef}
          menuOpen={menuState !== null}
          onFocusCapture={handleGutterFocus}
          onBlur={handleGutterBlur}
          onKeyDown={handleGutterKeyDown}
          onAddBelow={handleAddBelow}
          onGripClick={handleGripClick}
        />
      </DragHandle>

      {menuState && (
        <ContextMenu
          x={menuState.x}
          y={menuState.y}
          items={menuState.items}
          finalFocus={false}
          onClose={handleCloseMenu}
        />
      )}
    </>
  );
}
