import { f as LauncherRow } from '../../chunks/types-CN5hnNDz.js';
import { LauncherKindItem } from './launcherKinds.js';
export { L as LauncherApp, a as LauncherAppId, b as LauncherAppModel, e as LauncherListApp, g as LauncherWindowApp } from '../../chunks/types-CN5hnNDz.js';
import * as React from 'react';
import { MouseEvent } from 'react';
import '../../chunks/ContextMenu-DW4G4bQB.js';
import '@host/shared/kinds/core';

/**
 * The highlight over an app's rows — the one piece of list state every app
 * shares.
 *
 * - Resets whenever `resetKey` changes (the query, or which list the app
 *   shows): to the row keyed `preferredKey` if there is one, else the top.
 * - Until the user moves it, keeps landing on `preferredKey` as rows arrive —
 *   search results and lazily loaded levels come after the reset that asked
 *   for them.
 * - Clamped on read, because rows can shrink under it as data loads, without
 *   an arrow key to re-clamp it.
 */
declare function useLauncherList(rows: readonly LauncherRow[], resetKey: string, preferredKey?: string): {
    highlight: number;
    setHighlight: (index: number) => void;
    move: (delta: number) => void;
    highlightedRow: LauncherRow;
};

declare function keepOpen<F extends () => void>(onClick: F): F;

/**
 * Run `focus` once each time a tab is activated, never while the launcher is open: a tab it opened behind itself waits
 * until it closes. A focus that waits for a frame returns how to cancel it. `signal` asks for focus again when it changes while the tab is active (a shell that became ready).
 */
declare function useActivationFocus(isActive: boolean, focus: () => void | (() => void), signal?: string | number): void;

/** One row inside an app: icon, title, subtitle, and right-aligned extras. */
declare function LauncherRowView({ row, id, active, hovered, onHover, onSelect, onActivate, onContextMenu, registerRef }: {
    row: LauncherRow;
    /** DOM id, so the field can point `aria-activedescendant` at the active row. */
    id: string;
    /** Selected: moved by the arrows or a click, and what the detail pane shows. */
    active: boolean;
    /** The pointer is over it: a lighter tint than the selection, no other effect. */
    hovered: boolean;
    /** Omitted while the pointer must not react (the actions panel is open). */
    onHover?: () => void;
    onSelect?: () => void;
    onActivate: (keepOpen: boolean) => void;
    onContextMenu: (e: MouseEvent) => void;
    /** Set only on the active row, so the list can scroll it into view. */
    registerRef?: (el: HTMLButtonElement | null) => void;
}): React.JSX.Element;

/** What the Schema app is browsing, in the field after the app's name. Clicking it opens the connection picker. */
declare function ScopeChip({ label, connected, onClick }: {
    label: string;
    connected: boolean;
    onClick: () => void;
}): React.JSX.Element;

/** Open the launcher's Schema app on a saved item (a cluster's "Browse"). */
declare function browseItemInLauncher(item: LauncherKindItem): void;

export { LauncherRow, LauncherRowView, ScopeChip, browseItemInLauncher, keepOpen, useActivationFocus, useLauncherList };
