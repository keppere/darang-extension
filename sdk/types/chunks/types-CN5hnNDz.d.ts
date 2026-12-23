import { ReactNode } from 'react';
import { M as MenuItem } from './ContextMenu-DW4G4bQB.js';
import { RemoteKindId } from '@host/shared/kinds/core';

/** A saved item of an extension kind. */
interface LauncherKindItem {
    kind: RemoteKindId;
    id: string;
}
/** A home result an extension kind found: one of its saved items, or something inside one. */
interface LauncherKindResult {
    /** Stable across rebuilds, so a restored session finds the row again. */
    key: string;
    /** The heading results of the kind are listed under. */
    section: string;
    icon: ReactNode;
    title: string;
    /** What it is, in the small box beside the title. */
    badge: string;
    /** Where it lives. */
    detail: string;
    /** After the detail: how old what found it is. */
    note?: string;
    open: () => void;
    menu: () => MenuItem[];
}

type LauncherAppId = string;
/** One row inside an app. Apps describe rows; `LauncherListView` draws them. */
interface LauncherRow {
    /** Stable across reloads — used to find the row again, never an index. */
    key: string;
    title: string;
    subtitle?: string;
    icon?: ReactNode;
    /**
     * Right-aligned extras: counts, badges, the current value of a setting.
     * Display only — the row is itself a button, so nothing in here may be
     * interactive. Anything a row can do goes in `actions`.
     */
    accessories?: ReactNode;
    /** Tree rows: indent level. Omitted for flat lists. */
    depth?: number;
    expandable?: boolean;
    expanded?: boolean;
    /** The group this row belongs to. A header is drawn where the group changes. */
    section?: string;
    /** Text to highlight in `title` — usually the query. */
    match?: string;
}
/**
 * What an app hands the launcher on each render. Keyboard, scrolling, the
 * footer, the actions panel and empty/loading states are all drawn by the
 * shared `LauncherListView` from this — an app supplies data and behaviour,
 * never its own list.
 */
interface LauncherAppModel {
    rows: LauncherRow[];
    status: 'ready' | 'loading';
    /** Shown when `rows` is empty and nothing is loading. */
    emptyMessage: string;
    placeholder: string;
    /** Footer text on the left, e.g. "Schema · prod-pg · shop". */
    context: string;
    /** Label for the footer's Enter button for this row, e.g. "Open Table". */
    primaryLabel: (row: LauncherRow) => string;
    /** Enter or a click. `keepOpen` is Shift+Enter. `'close'` closes the launcher. */
    activate: (row: LauncherRow, opts: {
        keepOpen: boolean;
    }) => 'close' | 'stay';
    /** The actions shortcut or right-click — the same `MenuItem` shape the actions panel takes. */
    actions: (row: LauncherRow) => MenuItem[];
    /**
     * Left/Right (and Tab) while the query is empty. Return true if handled, or
     * `{ highlight }` to move the highlight to that row — a tree's "first child"
     * and "parent".
     */
    onArrow?: (row: LauncherRow, dir: 'left' | 'right') => boolean | {
        highlight: string;
    };
    /** Optional right-hand preview for the highlighted row. */
    renderDetail?: (row: LauncherRow) => ReactNode;
    /** Drawn in the field after the app's name — a connection chip, say. */
    fieldChips?: ReactNode;
    /**
     * Which list the app is showing, for apps with more than one (Settings'
     * options for one setting, Schema's connection picker). The highlight
     * resets whenever this or the query changes.
     */
    viewKey?: string;
    /** The row to highlight when the list is first shown — the current value, say. */
    highlightKey?: string;
    /**
     * Go back one level inside the app. Called by Escape (once the field is
     * empty), Backspace in an empty field and the back arrow, before they leave
     * the app. Return true if the app went back itself.
     */
    back?: () => boolean;
}
interface LauncherAppBase {
    id: LauncherAppId;
    title: string;
    subtitle: string;
    /** Extra words that find this app from the home query ("tables" → Schema). */
    keywords: readonly string[];
    /** Any component taking a pixel `size` — a lucide icon, say. */
    icon: (props: {
        size?: number;
    }) => ReactNode;
}
/** An app that lives inside the launcher: it lists rows and the launcher draws them. */
interface LauncherListApp extends LauncherAppBase {
    /**
     * The app's model. A hook, because apps subscribe to stores and load data;
     * `LauncherAppHost` is keyed on the app id, so hook order never changes
     * under one mounted host. Memoize the returned object — the host's
     * callbacks depend on it.
     */
    useModel: (query: string) => LauncherAppModel;
    /**
     * A lazy extension's stand-in, listed from its manifest until it activates (B3). The real app replaces it under
     * the same id with other hooks, so the host mounts afresh for it.
     */
    readonly isPlaceholder?: boolean;
}
/**
 * An entry that is listed with the apps but opens a window of its own (the
 * Settings window) instead of a list in the launcher: choosing it closes the
 * launcher and runs `onOpen`.
 */
interface LauncherWindowApp extends LauncherAppBase {
    onOpen: () => void;
}
type LauncherApp = LauncherListApp | LauncherWindowApp;

export type { LauncherApp as L, LauncherAppId as a, LauncherAppModel as b, LauncherKindItem as c, LauncherKindResult as d, LauncherListApp as e, LauncherRow as f, LauncherWindowApp as g };
