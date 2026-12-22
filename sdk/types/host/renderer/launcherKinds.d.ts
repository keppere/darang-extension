import { ReactNode } from 'react';
import { d as LauncherKindResult, c as LauncherKindItem } from '../../chunks/types-CN5hnNDz.js';
import { LauncherAppModel, LauncherRow } from './launcherApps.js';
import '../../chunks/ContextMenu-DW4G4bQB.js';
import '@host/shared/kinds/core';

/** The rows a kind adds under the Explorer's tree, and what the launcher does with them. */
interface LauncherAppSection extends Pick<LauncherAppModel, 'rows' | 'primaryLabel' | 'activate' | 'actions' | 'onArrow' | 'renderDetail'> {
    /** Whether a row is one of these. */
    owns: (row: LauncherRow) => boolean;
}
/** A saved item the Schema app can browse, as its connection picker lists it. */
interface LauncherPickerItem {
    key: string;
    item: LauncherKindItem;
    section: string;
    title: string;
    subtitle: string;
    icon: ReactNode;
    /** Whether a typed text (lower-cased, trimmed; empty matches all) finds it. */
    matches: (query: string) => boolean;
    /** Run once it is chosen, so its tree has something to read. */
    connect: () => void;
    detail: ReactNode;
}
/**
 * What an extension kind adds to the launcher. Every member is a hook and runs on every render, whichever surface shows;
 * `src/launcher/launcherKinds.ts` calls them for each installed kind.
 */
interface LauncherKindDef {
    /** The home search: its saved items and what its own index finds. Nothing with nothing typed. */
    useHomeResults: (query: string) => LauncherKindResult[];
    useExplorerSection: (query: string) => LauncherAppSection;
    usePickerItems: () => readonly LauncherPickerItem[];
    /** The Schema app on one item. `itemId` null means something else is showing: nothing loads. */
    useSchemaModel: (query: string, itemId: string | null, openPicker: () => void) => LauncherAppModel;
}

export { LauncherKindItem, LauncherKindResult };
export type { LauncherAppSection, LauncherKindDef, LauncherPickerItem };
