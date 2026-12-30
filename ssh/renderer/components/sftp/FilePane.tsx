import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowUp, Eye, EyeOff, File, FilePlus, FolderPlus, Link2, RefreshCw } from 'lucide-react';
import type { FileEntry } from '@ext/ssh/shared/types';
import { Button, ContextMenu, Input, type MenuItem } from '@host/renderer/ui';
import { CopyIcon, EditIcon, FolderIcon, TrashIcon } from '@host/renderer/icons';
import { hostDialogs } from '@host/renderer/uiState';
import { longBytes } from '@ext/ssh/renderer/monitorFormat';
import { localFiles as localfsApi } from '@host/renderer/localFiles';
import { permissions } from './permissions';
import { DRAG_TYPE, validName, type DragPayload, type FileSource } from './fileSource';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('sftp-pane');

type SortKey = 'name' | 'size' | 'mtime' | 'kind' | 'owner' | 'mode';

/** Where dropped files came from: the OS file manager, or the other pane. */
export type Received = { from: 'os' | FileSource['side']; paths: string[] };

interface Props {
  tabId: string;
  source: FileSource;
  /** "learning-pere", "This computer". */
  title: string;
  path: string | null;
  onNavigate: (path: string) => void;
  showHidden: boolean;
  onToggleHidden: () => void;
  /** Open a file (double-click, Enter). */
  onOpenFile: (path: string) => void;
  /** Files dropped here — from the OS or the other pane — into `dir`. */
  onReceive: (received: Received, dir: string) => void;
  /** Extra menu items for selected entries (Download, Upload, Open terminal here…). */
  entryItems?: (paths: string[], entries: FileEntry[]) => MenuItem[];
  /** Extra menu items for the folder itself (the pane's background). */
  folderItems?: (dir: string) => MenuItem[];
  /** Extra toolbar buttons, after the built-in ones, given the selected paths. */
  toolbar?: (selected: string[]) => React.ReactNode;
  /** Bumped to reload the listing (a transfer finished here). */
  refreshToken: number;
  /** Accept OS files dropped here. */
  acceptsOsFiles: boolean;
}

const KIND_LABEL: Record<FileEntry['kind'], string> = {
  dir: 'folder',
  file: 'file',
  link: 'link',
  other: 'special'
};

/** A folder, or a link that leads to one — something to open by going into it. */
export const isFolder = (e: FileEntry) =>
  e.kind === 'dir' || (e.kind === 'link' && e.linkTo === 'dir');

function when(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}  ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * A folder of one side of the SFTP tab: toolbar, editable path, and a
 * sortable, virtualised table (a /usr/lib holds thousands of entries).
 * Drag rows to the other pane to copy them; drop there, or on a folder row.
 */
export function FilePane({
  tabId,
  source,
  title,
  path,
  onNavigate,
  showHidden,
  onToggleHidden,
  onOpenFile,
  onReceive,
  entryItems,
  folderItems,
  toolbar,
  refreshToken,
  acceptsOsFiles
}: Props) {
  // The virtualizer's items change on scroll without React seeing new props;
  // the compiler must not memoise around it (see VirtualTree).
  'use no memo';
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'name', desc: false });
  const [typed, setTyped] = useState(path ?? '');
  const [renaming, setRenaming] = useState<string | null>(null);
  /** The rename was started from the context menu (see RenameInput). */
  const fromMenu = useRef(false);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(800);
  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => setTyped(path ?? ''), [path]);

  // ── Listing ──────────────────────────────────────────────────
  useEffect(() => {
    if (!path) return;
    let live = true;
    setLoading(true);
    source.list(path).then(
      listing => {
        if (!live) return;
        setEntries(listing.entries);
        setTruncated(listing.truncated);
        setError(null);
        setLoading(false);
      },
      (err: Error) => {
        if (!live) return;
        setEntries([]);
        setError(err.message);
        setLoading(false);
      }
    );
    return () => {
      live = false;
    };
  }, [source, path, refreshToken, reload]);

  // A new folder starts with nothing selected.
  useEffect(() => {
    setSelected(new Set());
    setAnchor(null);
    setRenaming(null);
  }, [path]);

  const refresh = useCallback(() => setReload(n => n + 1), []);

  const rows = useMemo(() => {
    const visible = showHidden ? entries : entries.filter(e => !e.name.startsWith('.'));
    const dir = sort.desc ? -1 : 1;
    const cmp = (a: FileEntry, b: FileEntry) => {
      // Folders first, whatever the order.
      const fa = isFolder(a) ? 0 : 1;
      const fb = isFolder(b) ? 0 : 1;
      if (fa !== fb) return fa - fb;
      switch (sort.key) {
        case 'size':
          // A folder's "size" is its directory entry, shown as "--": order folders by name.
          if (isFolder(a)) return a.name.localeCompare(b.name) * dir;
          return (a.size - b.size) * dir || a.name.localeCompare(b.name);
        case 'mtime':
          return (a.mtime - b.mtime) * dir || a.name.localeCompare(b.name);
        case 'kind':
          return (
            KIND_LABEL[a.kind].localeCompare(KIND_LABEL[b.kind]) * dir ||
            a.name.localeCompare(b.name)
          );
        case 'mode':
          return (a.mode - b.mode) * dir || a.name.localeCompare(b.name);
        case 'owner':
          return a.owner.localeCompare(b.owner) * dir || a.name.localeCompare(b.name);
        default:
          return a.name.localeCompare(b.name, undefined, { numeric: true }) * dir;
      }
    };
    return [...visible].sort(cmp);
  }, [entries, showHidden, sort]);

  // TanStack Virtual returns fresh functions each render, which the React
  // Compiler can't memoise around — as in VirtualTree.
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns functions the compiler cannot memoize
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 28,
    overscan: 12
  });

  const pathsOf = (names: Iterable<string>) => [...names].map(n => source.join(path ?? '/', n));
  const selectedEntries = rows.filter(r => selected.has(r.name));

  // ── Actions ──────────────────────────────────────────────────
  /** What the pane is doing that takes a while ("Deleting 3 items…"), for the status bar. */
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(
    async (what: string, fn: () => Promise<unknown>, doing?: string) => {
      if (doing) setBusy(doing);
      try {
        await fn();
      } catch (err) {
        await hostDialogs.alert({ title: `Could not ${what}`, message: errorMessage(err) });
      } finally {
        setBusy(null);
        refresh();
      }
    },
    [refresh]
  );

  const open = (entry: FileEntry) => {
    if (!path) return;
    const target = source.join(path, entry.name);
    if (isFolder(entry)) onNavigate(target);
    else if (entry.kind === 'link' && (entry.linkTo === null || entry.linkTo === 'other')) {
      void hostDialogs.alert({
        title: `Can't open ${entry.name}`,
        message:
          entry.linkTo === null
            ? 'It is a link that leads nowhere (or back to itself).'
            : 'It is a link to something that is neither a file nor a folder.'
      });
    } else if (entry.kind === 'file' || entry.kind === 'link') onOpenFile(target);
  };

  const up = () => {
    if (path && path !== '/' && !/^[A-Za-z]:\\?$/.test(path)) onNavigate(source.parent(path));
  };

  const create = async (kind: 'folder' | 'file') => {
    if (!path) return;
    const raw = await hostDialogs.prompt({
      title: kind === 'folder' ? 'New folder' : 'New file',
      message: `In ${path}`,
      promptPlaceholder: kind === 'folder' ? 'Folder name' : 'File name',
      confirmText: 'Create'
    });
    if (raw === null || raw === undefined) return;
    const name = validName(raw);
    if (!name) {
      await hostDialogs.alert({
        title: 'Not a valid name',
        message: 'A name cannot contain / or \\.'
      });
      return;
    }
    const target = source.join(path, name);
    await run(`create ${name}`, () =>
      kind === 'folder' ? source.mkdir(target) : source.touch(target)
    );
  };

  const commitRename = async (from: string, raw: string) => {
    setRenaming(null);
    fromMenu.current = false;
    // The input that had focus is gone: the table keeps the keyboard.
    scrollRef.current?.focus();
    const name = validName(raw);
    if (!path || !name || name === from) return;
    await run(`rename ${from}`, () =>
      source.rename(source.join(path, from), source.join(path, name))
    );
  };

  const remove = async (names: string[]) => {
    if (!path || names.length === 0) return;
    const folders = rows.filter(r => names.includes(r.name) && r.kind === 'dir').length;
    const one = names.length === 1;
    const ok = await hostDialogs.confirm({
      title: one ? `Delete ${names[0]}?` : `Delete ${names.length} items?`,
      message:
        (source.side === 'local'
          ? `${one ? 'It goes' : 'They go'} to the trash.`
          : `${one ? 'It is' : 'They are'} deleted on the server${
              folders
                ? `, ${one ? 'with everything in it' : 'folders with everything in them'}`
                : ''
            }. This can't be undone.`) +
        (names.length > 1
          ? `\n\n${names.slice(0, 8).join('\n')}${names.length > 8 ? '\n…' : ''}`
          : ''),
      confirmText: source.side === 'local' ? 'Move to trash' : 'Delete',
      isDangerous: true
    });
    if (!ok) return;
    await run(
      'delete',
      () => source.remove(pathsOf(names)),
      `Deleting ${names.length === 1 ? names[0] : `${names.length} items`}…`
    );
    setSelected(new Set());
  };

  const copyText = (text: string) =>
    void bestEffort(navigator.clipboard.writeText(text), 'copy path', log);

  // ── Selection ────────────────────────────────────────────────
  const click = (e: React.MouseEvent, name: string) => {
    const names = rows.map(r => r.name);
    // The anchor may be gone (deleted, hidden, another folder): then the click starts afresh.
    if (e.shiftKey && anchor && names.includes(anchor)) {
      const [a, b] = [names.indexOf(anchor), names.indexOf(name)].sort((x, y) => x - y);
      setSelected(new Set(names.slice(a, b + 1)));
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setSelected(s => {
        const next = new Set(s);
        if (next.has(name)) next.delete(name);
        else next.add(name);
        return next;
      });
    } else {
      setSelected(new Set([name]));
    }
    setAnchor(name);
  };

  const menuFor = (names: string[]): MenuItem[] => {
    const chosen = rows.filter(r => names.includes(r.name));
    const single = chosen.length === 1 ? chosen[0] : null;
    return [
      ...(single
        ? [{ label: 'Open', onClick: () => open(single) }, { divider: true } as MenuItem]
        : []),
      ...(entryItems?.(pathsOf(names), chosen) ?? []),
      ...(single
        ? [
            {
              label: 'Rename',
              icon: <EditIcon />,
              onClick: () => {
                fromMenu.current = true;
                setRenaming(single.name);
              }
            },
            { divider: true } as MenuItem,
            {
              label: 'Copy name',
              icon: <CopyIcon />,
              onClick: () => copyText(single.name)
            },
            {
              label: 'Copy path',
              icon: <CopyIcon />,
              onClick: () => copyText(source.join(path ?? '/', single.name))
            }
          ]
        : []),
      { divider: true },
      { label: 'Delete', icon: <TrashIcon />, danger: true, onClick: () => void remove(names) }
    ];
  };

  const folderMenu = (): MenuItem[] => [
    { label: 'New folder', icon: <FolderIcon />, onClick: () => void create('folder') },
    { label: 'New file', icon: <File size={13} />, onClick: () => void create('file') },
    { divider: true },
    ...(path ? (folderItems?.(path) ?? []) : []),
    { label: 'Refresh', onClick: refresh }
  ];

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (renaming) return;
    const names = rows.map(r => r.name);
    const current = anchor ? names.indexOf(anchor) : -1;
    const move = (to: number) => {
      const name = names[Math.max(0, Math.min(names.length - 1, to))];
      if (!name) return;
      setSelected(new Set([name]));
      setAnchor(name);
      virtualizer.scrollToIndex(names.indexOf(name));
    };
    switch (e.key) {
      case 'ArrowDown':
        move(current + 1);
        break;
      case 'ArrowUp':
        move(current - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(names.length - 1);
        break;
      case 'Enter': {
        const entry = rows.find(r => r.name === anchor);
        if (entry) open(entry);
        break;
      }
      case 'Backspace':
        // Cmd+Backspace is macOS's delete (no forward-delete key on many Macs).
        if (e.metaKey) void remove([...selected]);
        else up();
        break;
      case 'F2':
        fromMenu.current = false;
        if (anchor) setRenaming(anchor);
        break;
      case 'Delete':
        void remove([...selected]);
        break;
      case 'F5':
        refresh();
        break;
      case 'a':
        if (!(e.ctrlKey || e.metaKey)) return;
        setSelected(new Set(names));
        break;
      default:
        return;
    }
    // Keys the pane used must not reach the app (F5 would run a query).
    e.preventDefault();
    e.stopPropagation();
  };

  // ── Drag and drop ────────────────────────────────────────────
  const dragStart = (e: React.DragEvent, name: string) => {
    const names = selected.has(name) ? [...selected] : [name];
    if (!selected.has(name)) {
      setSelected(new Set([name]));
      setAnchor(name);
    }
    const payload: DragPayload = { tabId, from: source.side, paths: pathsOf(names) };
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'copy';
  };

  const incoming = (e: React.DragEvent): boolean =>
    e.dataTransfer.types.includes(DRAG_TYPE) ||
    (acceptsOsFiles && e.dataTransfer.types.includes('Files'));

  const dragOver = (e: React.DragEvent, target: string) => {
    if (!incoming(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDropTarget(target);
  };

  const drop = (e: React.DragEvent, dir: string) => {
    setDropTarget(null);
    if (!incoming(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    if (raw) {
      try {
        const payload = JSON.parse(raw) as DragPayload;
        // Only from this tab's other pane: a drag from another tab names paths
        // on another host, or the same side.
        if (payload.tabId !== tabId || payload.from === source.side) return;
        onReceive({ from: payload.from, paths: payload.paths }, dir);
      } catch {
        // Not ours.
      }
      return;
    }
    if (!acceptsOsFiles) return;
    const paths = [...e.dataTransfer.files]
      .map(f => localfsApi.pathForDroppedFile(f))
      .filter(Boolean);
    if (paths.length) onReceive({ from: 'os', paths }, dir);
  };

  const header = (key: SortKey, label: string, className: string) => (
    <button
      type="button"
      className={`hover:text-text-primary flex items-center gap-1 truncate text-left ${className}`}
      onClick={() => setSort(s => ({ key, desc: s.key === key ? !s.desc : false }))}
      aria-label={`Sort by ${label}`}
    >
      {label}
      {sort.key === key && <span aria-hidden>{sort.desc ? '▼' : '▲'}</span>}
    </button>
  );

  // Columns give way as the pane narrows (side by side, or a small window):
  // permissions first, then owner, then kind, then the date — name and size always stay.
  const showOwner = source.side === 'remote' && width >= 580;
  const showMode = source.side === 'remote' && width >= 680;
  const showKind = width >= 500;
  const showDate = width >= 400;
  const columns = [
    'minmax(120px,1fr)',
    '80px',
    ...(showDate ? ['140px'] : []),
    ...(showKind ? ['60px'] : []),
    ...(showOwner ? ['90px'] : []),
    ...(showMode ? ['90px'] : [])
  ].join(' ');

  return (
    <section
      ref={sectionRef}
      className="bg-bg-app flex h-full min-h-0 min-w-0 flex-col"
      aria-label={`${title} files`}
      data-testid={`sftp-pane-${source.side}`}
    >
      {/* ── Toolbar and path. */}
      <div className="flex flex-wrap items-center gap-1 px-2 pt-1.5">
        <span
          className={`text-text-muted mr-1 min-w-0 flex-1 truncate text-[10px] font-semibold tracking-wider uppercase ${
            // Too narrow for the title and the buttons on one line: the title gets its own.
            width < 460 ? 'basis-full' : ''
          }`}
          title={title}
        >
          {title}
        </span>
        <Button size="sm" variant="ghost" title="Up (Backspace)" aria-label="Up" onClick={up}>
          <ArrowUp size={14} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          title="Refresh (F5)"
          aria-label="Refresh"
          onClick={refresh}
        >
          <RefreshCw size={14} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          title="New folder"
          aria-label="New folder"
          onClick={() => void create('folder')}
        >
          <FolderPlus size={14} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          title="New file"
          aria-label="New file"
          onClick={() => void create('file')}
        >
          <FilePlus size={14} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          title={showHidden ? 'Hide hidden files' : 'Show hidden files'}
          aria-label={showHidden ? 'Hide hidden files' : 'Show hidden files'}
          aria-pressed={showHidden}
          onClick={onToggleHidden}
        >
          {showHidden ? <Eye size={14} /> : <EyeOff size={14} />}
        </Button>
        {toolbar?.(pathsOf(selected))}
      </div>
      <div className="border-border-subtle border-b px-2 pt-1 pb-1.5">
        <form
          className="min-w-0"
          onSubmit={e => {
            e.preventDefault();
            // An input can't hold a newline, so a folder named with one shows
            // without it: Enter on the path as shown means "here", not that path.
            if (path && typed === path.replace(/[\r\n]/g, '')) {
              refresh();
              return;
            }
            source
              .resolve(typed, path ?? undefined)
              .then(onNavigate, (err: Error) =>
                hostDialogs.alert({ title: 'No such folder', message: err.message })
              );
          }}
        >
          <Input
            size="sm"
            aria-label={`${title} path`}
            className="font-mono text-xs"
            value={typed}
            onChange={e => setTyped(e.target.value)}
            // Nothing to type against until the first folder is known.
            disabled={!path}
            spellCheck={false}
          />
        </form>
      </div>

      {/* ── Column headings. */}
      <div
        className="border-border-subtle text-text-muted grid gap-2 border-b px-3 py-1.5 text-[10px] font-semibold tracking-wider uppercase"
        style={{ gridTemplateColumns: columns }}
        role="row"
      >
        {header('name', 'Name', '')}
        {header('size', 'Size', 'justify-end')}
        {showDate && header('mtime', 'Modified', '')}
        {showKind && header('kind', 'Kind', '')}
        {showOwner && header('owner', 'Owner', '')}
        {showMode && header('mode', 'Permissions', '')}
      </div>

      {/* ── Entries. */}
      <div
        ref={scrollRef}
        className={`relative min-h-0 flex-1 overflow-auto outline-none ${
          dropTarget === '.' ? 'bg-accent-subtle' : ''
        }`}
        tabIndex={0}
        role="grid"
        aria-label={`${title}: ${path ?? ''}`}
        aria-multiselectable
        onKeyDown={onKeyDown}
        onClick={e => {
          if (e.target === e.currentTarget) setSelected(new Set());
        }}
        onContextMenu={e => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, items: folderMenu() });
        }}
        onDragOver={e => dragOver(e, '.')}
        onDragLeave={e => {
          // Moving onto a row inside the pane is not leaving it.
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget(null);
        }}
        onDrop={e => path && drop(e, path)}
      >
        {error && <div className="text-error p-4 text-xs">{error}</div>}
        {!error && !loading && rows.length === 0 && path && (
          <div className="text-text-muted p-4 text-xs italic">Empty folder</div>
        )}
        {truncated && (
          <div className="text-warning px-3 py-1 text-[11px]">
            Showing the first {entries.length.toLocaleString()} entries.
          </div>
        )}
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
          {virtualizer.getVirtualItems().map(item => {
            const entry = rows[item.index];
            const isSel = selected.has(entry.name);
            const folder = isFolder(entry);
            const target = path ? source.join(path, entry.name) : entry.name;
            return (
              <div
                key={entry.name}
                role="row"
                aria-selected={isSel}
                aria-label={entry.name}
                draggable={renaming !== entry.name}
                className={`absolute top-0 left-0 grid w-full cursor-default items-center gap-2 px-3 text-xs select-none ${
                  dropTarget === entry.name
                    ? 'bg-accent-subtle'
                    : isSel
                      ? 'bg-bg-active'
                      : 'hover:bg-bg-hover'
                }`}
                style={{
                  height: item.size,
                  transform: `translateY(${item.start}px)`,
                  gridTemplateColumns: columns
                }}
                onClick={e => click(e, entry.name)}
                onDoubleClick={() => open(entry)}
                onContextMenu={e => {
                  e.preventDefault();
                  e.stopPropagation();
                  const names = isSel ? [...selected] : [entry.name];
                  if (!isSel) {
                    setSelected(new Set([entry.name]));
                    setAnchor(entry.name);
                  }
                  setMenu({ x: e.clientX, y: e.clientY, items: menuFor(names) });
                }}
                onDragStart={e => dragStart(e, entry.name)}
                onDragOver={
                  folder ? e => (e.stopPropagation(), dragOver(e, entry.name)) : undefined
                }
                onDrop={folder ? e => drop(e, target) : undefined}
              >
                <span className="flex min-w-0 items-center gap-1.5" role="gridcell">
                  <span className="text-text-muted shrink-0">
                    {folder ? <FolderIcon /> : <File size={13} />}
                  </span>
                  {renaming === entry.name ? (
                    <RenameInput
                      initial={entry.name}
                      guardFocus={fromMenu.current}
                      onDone={value => void commitRename(entry.name, value)}
                      onCancel={() => {
                        fromMenu.current = false;
                        setRenaming(null);
                      }}
                    />
                  ) : (
                    <span className="truncate" title={entry.name}>
                      {entry.name}
                    </span>
                  )}
                  {entry.kind === 'link' && (
                    <Link2 size={11} className="text-text-muted shrink-0" aria-label="link" />
                  )}
                </span>
                <span className="text-text-secondary text-right font-mono" role="gridcell">
                  {folder ? '--' : longBytes(entry.size)}
                </span>
                {showDate && (
                  <span className="text-text-secondary truncate font-mono" role="gridcell">
                    {when(entry.mtime)}
                  </span>
                )}
                {showKind && (
                  <span className="text-text-muted" role="gridcell">
                    {KIND_LABEL[entry.kind]}
                  </span>
                )}
                {showOwner && (
                  <span className="text-text-muted truncate" title={entry.owner} role="gridcell">
                    {entry.owner}
                  </span>
                )}
                {showMode && (
                  <span
                    className="text-text-muted truncate font-mono"
                    title={entry.mode.toString(8).padStart(4, '0')}
                    role="gridcell"
                  >
                    {permissions(entry.mode)}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="border-border-subtle text-text-muted flex gap-3 border-t px-3 py-1 text-[11px]">
        <span>
          {rows.length} item{rows.length === 1 ? '' : 's'}
        </span>
        {selectedEntries.length > 0 && <span>{selectedEntries.length} selected</span>}
        {loading && <span>Loading…</span>}
        {busy && (
          <span className="text-text-secondary" role="status">
            {busy}
          </span>
        )}
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />
      )}
    </section>
  );
}

function RenameInput({
  initial,
  guardFocus,
  onDone,
  onCancel
}: {
  initial: string;
  /** Opened from the context menu, whose closing hands focus back to the table. */
  guardFocus: boolean;
  onDone: (value: string) => void;
  onCancel: () => void;
}) {
  const done = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const mountedAt = useRef(0);
  useEffect(() => {
    mountedAt.current = Date.now();
  }, []);
  const finish = (value: string) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  return (
    <input
      ref={input}
      aria-label="New name"
      autoFocus
      defaultValue={initial}
      className="bg-bg-base border-accent text-text-primary min-w-0 flex-1 rounded-sm border px-1 py-0.5 text-xs outline-none"
      onClick={e => e.stopPropagation()}
      onFocus={e => {
        // Select the name, not the extension.
        const dot = initial.lastIndexOf('.');
        e.currentTarget.setSelectionRange(0, dot > 0 ? dot : initial.length);
      }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(e.currentTarget.value);
        if (e.key === 'Escape') {
          done.current = true;
          onCancel();
        }
      }}
      onBlur={e => {
        // Opened from the context menu, the menu hands focus back to the table
        // as it closes — just after this field took it. That isn't the user
        // leaving the field: take focus back rather than save the old name.
        if (guardFocus && Date.now() - mountedAt.current < 400) {
          requestAnimationFrame(() => input.current?.focus());
          return;
        }
        finish(e.currentTarget.value);
      }}
    />
  );
}
