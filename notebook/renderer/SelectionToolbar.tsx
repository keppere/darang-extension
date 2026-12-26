import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import type { BubbleMenuPluginProps } from '@tiptap/extension-bubble-menu';
import { NodeSelection, PluginKey } from '@tiptap/pm/state';
import { useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { applyInlineNoteColor } from '@ext/notebook/renderer/blockActions';
import { isNoteColorId, type NoteColorId } from '@ext/notebook/renderer/noteColors';
import type { NoteColorKind } from '@ext/notebook/renderer/noteColorHistory';
import {
  ColorDropdown,
  FormatMarkButtons,
  LinkEditorRow,
  TurnIntoDropdown
} from '@ext/notebook/renderer/SelectionToolbarMenus';
import { EXTENSION_BLOCK_NODE } from '@ext/notebook/renderer/extensionBlocks';
import {
  isAllowedNotebookLinkUri,
  normalizeNotebookLinkInput
} from '@ext/notebook/renderer/notebookSchema';

const BUBBLE_MENU_KEY = new PluginKey('notebookSelectionToolbar');

const HIDDEN_NODE_SELECTION_TYPES = new Set([
  'image',
  'pageBlock',
  'pageLink',
  'horizontalRule',
  EXTENSION_BLOCK_NODE
]);

function getBlockTypeLabel(editor: Editor): string {
  for (const level of [1, 2, 3, 4, 5, 6] as const) {
    if (editor.isActive('heading', { level })) return `H${level}`;
  }
  if (editor.isActive('taskList')) return 'To-do';
  if (editor.isActive('bulletList')) return 'Bulleted list';
  if (editor.isActive('orderedList')) return 'Numbered list';
  if (editor.isActive('blockquote')) return 'Quote';
  return 'Text';
}

export interface SelectionToolbarProps {
  editor: Editor | null;
  scrollerEl?: HTMLElement | null;
}

export function SelectionToolbar({ editor, scrollerEl = null }: SelectionToolbarProps) {
  if (!editor) return null;
  return <SelectionToolbarInner editor={editor} scrollerEl={scrollerEl} />;
}

function useToolbarPortalHost(): HTMLDivElement | null {
  const [portalHost] = useState<HTMLDivElement | null>(() => {
    if (typeof document === 'undefined') return null;
    const host = document.createElement('div');
    host.dataset.notebookToolbarHost = 'true';
    Object.assign(host.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      width: '0',
      height: '0',
      zIndex: '9999'
    });
    return host;
  });

  useEffect(() => {
    if (!portalHost || typeof document === 'undefined') return;
    document.body.appendChild(portalHost);
    return () => {
      portalHost.remove();
    };
  }, [portalHost]);

  return portalHost;
}

function createBubbleOptions(
  scrollerEl: HTMLElement | null,
  onShow: () => void,
  onHide: () => void
): NonNullable<BubbleMenuPluginProps['options']> {
  const boundary = scrollerEl ?? undefined;
  return {
    strategy: 'fixed',
    placement: 'top-start',
    offset: 8,
    flip: { boundary, padding: 8, fallbackPlacements: ['bottom-start', 'top', 'bottom'] },
    shift: { boundary, padding: 8 },
    hide: boundary ? { boundary, padding: 4 } : false,
    scrollTarget: scrollerEl ?? window,
    onShow,
    onHide
  };
}

function useScrollerWidth(editor: Editor, scrollerEl: HTMLElement | null): number | null {
  const [scrollerWidth, setScrollerWidth] = useState<number | null>(() =>
    scrollerEl && scrollerEl.clientWidth > 0 ? scrollerEl.clientWidth : null
  );
  const [prevScrollerEl, setPrevScrollerEl] = useState(scrollerEl);
  if (scrollerEl !== prevScrollerEl) {
    setPrevScrollerEl(scrollerEl);
    setScrollerWidth(scrollerEl && scrollerEl.clientWidth > 0 ? scrollerEl.clientWidth : null);
  }

  useEffect(() => {
    if (!scrollerEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const next = scrollerEl.clientWidth > 0 ? scrollerEl.clientWidth : null;
      setScrollerWidth(next);
      if (!editor.isDestroyed) {
        editor.view.dispatch(editor.state.tr.setMeta(BUBBLE_MENU_KEY, 'updatePosition'));
      }
    });
    observer.observe(scrollerEl);
    return () => observer.disconnect();
  }, [scrollerEl, editor]);

  return scrollerWidth;
}

function useSelectionToolbarShortcuts(params: {
  editor: Editor;
  isMenuVisible: boolean;
  linkOpen: boolean;
  turnIntoOpen: boolean;
  colorOpen: boolean;
  onDismissLink: () => void;
  onDismissTurnInto: () => void;
  onDismissColor: () => void;
  onDismissToolbar: () => void;
  onOpenLinkFromRange: () => void;
}) {
  const {
    editor,
    isMenuVisible,
    linkOpen,
    turnIntoOpen,
    colorOpen,
    onDismissLink,
    onDismissTurnInto,
    onDismissColor,
    onDismissToolbar,
    onOpenLinkFromRange
  } = params;

  useEffect(() => {
    if (!isMenuVisible) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (linkOpen) {
        onDismissLink();
        return;
      }
      if (turnIntoOpen) {
        onDismissTurnInto();
        return;
      }
      if (colorOpen) {
        onDismissColor();
        return;
      }
      onDismissToolbar();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [
    isMenuVisible,
    linkOpen,
    turnIntoOpen,
    colorOpen,
    onDismissLink,
    onDismissTurnInto,
    onDismissColor,
    onDismissToolbar
  ]);

  useEffect(() => {
    const dom = editor.view.dom;
    const handleEditorKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== 'k') return;
      if (!editor.isEditable || editor.isActive('codeBlock')) return;
      const { selection } = editor.state;
      if (
        selection instanceof NodeSelection &&
        HIDDEN_NODE_SELECTION_TYPES.has(selection.node.type.name)
      ) {
        return;
      }

      if (selection.empty) {
        if (!editor.isActive('link')) return;
        e.preventDefault();
        e.stopPropagation();
        editor.chain().focus().extendMarkRange('link').run();
        requestAnimationFrame(() => {
          if (!editor.isDestroyed) onOpenLinkFromRange();
        });
        return;
      }

      if (editor.state.doc.textBetween(selection.from, selection.to).trim().length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      onOpenLinkFromRange();
    };
    dom.addEventListener('keydown', handleEditorKeyDown);
    return () => dom.removeEventListener('keydown', handleEditorKeyDown);
  }, [editor, onOpenLinkFromRange]);
}

function useToolbarEditorSnapshot(editor: Editor) {
  return useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      const { from, to } = ed.state.selection;
      const linkAttrs = ed.getAttributes('link') as { href?: string };
      const textColorAttrs = ed.getAttributes('textColor') as { color?: unknown };
      const highlightAttrs = ed.getAttributes('textHighlight') as { color?: unknown };
      return {
        from,
        to,
        isBold: ed.isActive('bold'),
        isItalic: ed.isActive('italic'),
        isStrike: ed.isActive('strike'),
        isCode: ed.isActive('code'),
        isLink: ed.isActive('link'),
        activeTextColor: isNoteColorId(textColorAttrs.color) ? textColorAttrs.color : null,
        activeTextHighlight: isNoteColorId(highlightAttrs.color) ? highlightAttrs.color : null,
        linkHref: typeof linkAttrs.href === 'string' ? linkAttrs.href : '',
        blockLabel: getBlockTypeLabel(ed)
      };
    }
  });
}

function computeToolbarMaxWidth(scrollerWidth: number | null): string {
  return scrollerWidth && scrollerWidth > 0
    ? `min(calc(100vw - 16px), ${Math.max(140, scrollerWidth - 16)}px)`
    : 'calc(100vw - 16px)';
}

function shouldShowSelectionToolbar(
  params: Parameters<NonNullable<BubbleMenuPluginProps['shouldShow']>>[0],
  dismissedSelectionRef: React.RefObject<string | null>
): boolean {
  const { editor: ed, element, view, state, from, to } = params;
  if (!ed.isEditable) return false;
  if (state.selection.empty) {
    dismissedSelectionRef.current = null;
    return false;
  }
  if (ed.isActive('codeBlock')) return false;
  if (
    state.selection instanceof NodeSelection &&
    HIDDEN_NODE_SELECTION_TYPES.has(state.selection.node.type.name)
  ) {
    return false;
  }

  const key = `${from}:${to}`;
  if (dismissedSelectionRef.current && dismissedSelectionRef.current !== key) {
    dismissedSelectionRef.current = null;
  }
  if (dismissedSelectionRef.current === key) return false;
  if (state.doc.textBetween(from, to).trim().length === 0) return false;

  return view.hasFocus() || element.contains(document.activeElement);
}

function submitSelectionLink(editor: Editor, linkUrl: string): string | null {
  const normalized = normalizeNotebookLinkInput(linkUrl);
  if (!normalized) {
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    return null;
  }
  if (!isAllowedNotebookLinkUri(normalized)) {
    return 'Only http, https, or mailto links are allowed';
  }
  editor.chain().focus().extendMarkRange('link').setLink({ href: normalized }).run();
  return null;
}

function ToolbarActionsRow({
  editor,
  snapshot,
  turnIntoOpen,
  colorOpen,
  turnIntoTriggerRef,
  colorTriggerRef,
  onToggleTurnInto,
  onCloseTurnInto,
  onToggleLinkEditor,
  onToggleColor,
  onSelectColor
}: {
  editor: Editor;
  snapshot: ReturnType<typeof useToolbarEditorSnapshot>;
  turnIntoOpen: boolean;
  colorOpen: boolean;
  turnIntoTriggerRef: React.RefObject<HTMLButtonElement | null>;
  colorTriggerRef: React.RefObject<HTMLButtonElement | null>;
  onToggleTurnInto: () => void;
  onCloseTurnInto: () => void;
  onToggleLinkEditor: () => void;
  onToggleColor: () => void;
  onSelectColor: (kind: NoteColorKind, color: NoteColorId | null) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-0.5">
      <TurnIntoDropdown
        editor={editor}
        blockLabel={snapshot.blockLabel}
        open={turnIntoOpen}
        triggerRef={turnIntoTriggerRef}
        onToggle={onToggleTurnInto}
        onClose={onCloseTurnInto}
      />
      <div className="bg-border mx-1 h-4 w-px" />
      <FormatMarkButtons
        editor={editor}
        isBold={snapshot.isBold}
        isItalic={snapshot.isItalic}
        isStrike={snapshot.isStrike}
        isCode={snapshot.isCode}
        isLink={snapshot.isLink}
        onToggleLinkEditor={onToggleLinkEditor}
      />
      <ColorDropdown
        activeTextColor={snapshot.activeTextColor}
        activeBackgroundColor={snapshot.activeTextHighlight}
        open={colorOpen}
        triggerRef={colorTriggerRef}
        onToggle={onToggleColor}
        onSelectColor={onSelectColor}
      />
    </div>
  );
}

function SelectionToolbarInner({
  editor,
  scrollerEl
}: {
  editor: Editor;
  scrollerEl: HTMLElement | null;
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [turnIntoOpen, setTurnIntoOpen] = useState(false);
  const [colorOpen, setColorOpen] = useState(false);
  const [isMenuVisible, setIsMenuVisible] = useState(false);
  const scrollerWidth = useScrollerWidth(editor, scrollerEl);
  const portalHost = useToolbarPortalHost();

  const dismissedSelectionRef = useRef<string | null>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const turnIntoTriggerRef = useRef<HTMLButtonElement>(null);
  const colorTriggerRef = useRef<HTMLButtonElement>(null);
  const editorSnapshot = useToolbarEditorSnapshot(editor);

  const resetSubmenus = useCallback(() => {
    setLinkOpen(false);
    setTurnIntoOpen(false);
    setColorOpen(false);
    setLinkError(null);
  }, []);

  const selectionKey = `${editorSnapshot.from}:${editorSnapshot.to}`;
  const [prevSelectionKey, setPrevSelectionKey] = useState(selectionKey);
  if (selectionKey !== prevSelectionKey) {
    setPrevSelectionKey(selectionKey);
    resetSubmenus();
  }

  const focusLinkInput = useCallback(() => {
    requestAnimationFrame(() => {
      linkInputRef.current?.focus();
      linkInputRef.current?.select();
    });
  }, []);

  const dismissToolbar = useCallback(() => {
    const { from, to } = editor.state.selection;
    dismissedSelectionRef.current = `${from}:${to}`;
    resetSubmenus();
    editor.view.dispatch(editor.state.tr.setMeta(BUBBLE_MENU_KEY, 'hide'));
    editor.commands.focus();
  }, [editor, resetSubmenus]);

  const dismissLink = useCallback(() => {
    setLinkOpen(false);
    setLinkError(null);
    editor.commands.focus();
  }, [editor]);

  const dismissTurnInto = useCallback(() => {
    turnIntoTriggerRef.current?.focus();
    setTurnIntoOpen(false);
  }, []);
  const dismissColor = useCallback(() => {
    colorTriggerRef.current?.focus();
    setColorOpen(false);
  }, []);

  const openLinkFromRange = useCallback(() => {
    const { from, to } = editor.state.selection;
    if (editor.state.doc.textBetween(from, to).trim().length === 0) return;
    dismissedSelectionRef.current = null;
    const attrs = editor.getAttributes('link') as { href?: string };
    const href = typeof attrs.href === 'string' ? attrs.href : '';
    setTurnIntoOpen(false);
    setColorOpen(false);
    setLinkError(null);
    setLinkUrl(href || 'https://');
    setLinkOpen(true);
    editor.view.dispatch(editor.state.tr.setMeta(BUBBLE_MENU_KEY, 'show'));
    focusLinkInput();
  }, [editor, focusLinkInput]);

  useSelectionToolbarShortcuts({
    editor,
    isMenuVisible,
    linkOpen,
    turnIntoOpen,
    colorOpen,
    onDismissLink: dismissLink,
    onDismissTurnInto: dismissTurnInto,
    onDismissColor: dismissColor,
    onDismissToolbar: dismissToolbar,
    onOpenLinkFromRange: openLinkFromRange
  });

  const shouldShow = useCallback<NonNullable<BubbleMenuPluginProps['shouldShow']>>(
    params => shouldShowSelectionToolbar(params, dismissedSelectionRef),
    []
  );

  const bubbleOptions = useMemo<NonNullable<BubbleMenuPluginProps['options']>>(
    () =>
      createBubbleOptions(
        scrollerEl,
        () => setIsMenuVisible(true),
        () => {
          setIsMenuVisible(false);
          resetSubmenus();
        }
      ),
    [scrollerEl, resetSubmenus]
  );

  const openLinkEditor = () => {
    setTurnIntoOpen(false);
    setColorOpen(false);
    setLinkError(null);
    setLinkUrl(editorSnapshot.linkHref || 'https://');
    setLinkOpen(prev => !prev);
    focusLinkInput();
  };

  const applyLink = () => {
    const err = submitSelectionLink(editor, linkUrl);
    if (err) {
      setLinkError(err);
      return;
    }
    setLinkOpen(false);
    setLinkError(null);
  };

  const appendToPortalHost = useCallback(() => portalHost ?? document.body, [portalHost]);
  const toolbarMaxWidth = computeToolbarMaxWidth(scrollerWidth);

  return (
    <BubbleMenu
      editor={editor}
      pluginKey={BUBBLE_MENU_KEY}
      shouldShow={shouldShow}
      updateDelay={0}
      appendTo={portalHost ? appendToPortalHost : undefined}
      style={{ zIndex: 9999 }}
      options={bubbleOptions}
    >
      <div
        data-testid="notebook-selection-toolbar"
        role="toolbar"
        aria-label="Text formatting"
        style={{ maxWidth: toolbarMaxWidth }}
        className="bg-bg-elevated border-border relative z-9999 flex flex-col gap-1.5 rounded-md border p-1 shadow-lg"
      >
        <ToolbarActionsRow
          editor={editor}
          snapshot={editorSnapshot}
          turnIntoOpen={turnIntoOpen}
          colorOpen={colorOpen}
          turnIntoTriggerRef={turnIntoTriggerRef}
          colorTriggerRef={colorTriggerRef}
          onToggleTurnInto={() => {
            setLinkOpen(false);
            setColorOpen(false);
            setTurnIntoOpen(prev => !prev);
          }}
          onCloseTurnInto={() => setTurnIntoOpen(false)}
          onToggleLinkEditor={openLinkEditor}
          onToggleColor={() => {
            setLinkOpen(false);
            setTurnIntoOpen(false);
            setColorOpen(prev => !prev);
          }}
          onSelectColor={(kind, color) => {
            applyInlineNoteColor(editor, kind, color);
            setColorOpen(false);
          }}
        />

        {linkOpen && (
          <LinkEditorRow
            inputRef={linkInputRef}
            linkUrl={linkUrl}
            linkError={linkError}
            hasExistingLink={editorSnapshot.isLink}
            onUrlChange={next => {
              setLinkUrl(next);
              if (linkError) setLinkError(null);
            }}
            onApply={applyLink}
            onRemove={() => {
              editor.chain().focus().extendMarkRange('link').unsetLink().run();
              resetSubmenus();
            }}
            onCancel={dismissLink}
          />
        )}
      </div>
    </BubbleMenu>
  );
}
