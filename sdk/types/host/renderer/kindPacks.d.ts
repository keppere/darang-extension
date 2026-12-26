import { KindCore, RemoteKindId } from '@host/shared/kinds/core';
export { RemoteKindId } from '@host/shared/kinds/core';
import { Disposable } from '@host/shared/registry';
import { AppWindowDef } from '@host/renderer/appWindows';
import { ConnectionKindInput, ConnectionKindDef } from '@host/renderer/connectionKinds';
import { HomeResourceDef } from '@host/renderer/homeResources';
import { KindItemsDef } from '@host/renderer/kindItems';
import { LauncherKindDef } from '@host/renderer/launcherKinds';
import { NavigatorRootDef } from '@host/renderer/navigatorRoots';
import { SettingsPageDef } from '@host/renderer/settingsPages';
import { SidebarSectionDef } from '@host/renderer/sidebarSections';
import { TunnelSourceDef } from '@host/renderer/tunnelSources';

/**
 * Everything a connection-kind package gives the renderer, registered
 * through `ctx.kinds.register` first thing in `activate`. One complete object, so the compiler lists every gap.
 */
interface KindRendererPack {
    readonly core: KindCore;
    /** Its name, icon and what a paste is: Home's type tab, the navigator's root, the picker's paste box. */
    readonly input: ConnectionKindInput;
    /** The kind in the connection dialog. */
    readonly connectionKind: ConnectionKindDef;
    /** Its saved items, read by Home, the navigator and the assistant. */
    readonly items: KindItemsDef;
    /** Left out by a kind that is not listed as a connection. */
    readonly homeResource?: HomeResourceDef;
    /** The sidebar section its tabs are grouped under, for a kind that has tabs per item. */
    readonly sidebarSection?: SidebarSectionDef;
    /**
     * `false` for items that nothing connects to (the settings something else is sent with): Home's cards, counts and filters
     * and the New Connection picker leave the kind out. The launcher, sync, workspaces, the master key and the assistant do not.
     */
    readonly isListedAsConnection?: false;
    /** Its root in the navigator, when `core.navigatorRoot`. */
    readonly navigatorRoot?: NavigatorRootDef;
    /** What it adds to the launcher beside the databases' tree (clusters). */
    readonly launcher?: LauncherKindDef;
    /** How a database connection is tunnelled through one of its items. */
    readonly tunnelSource?: TunnelSourceDef;
    /** Its pages in the Settings window, in order. */
    readonly settingsPages: readonly SettingsPageDef[];
    /** The windows it opens over the app (`showAppWindow`), by the id the assistant's view of the screen uses. */
    readonly appWindows: Readonly<Record<string, AppWindowDef>>;
}
/**
 * Registers the pack and its core. Registering the same pack again is a no-op: tests may activate a kind twice.
 */
declare function registerKindRendererPack(pack: KindRendererPack): Disposable;
/** The renderer half of the installed kind `id`, or undefined when it is not installed. */
declare function kindRendererPack(id: RemoteKindId): KindRendererPack | undefined;
/**
 * The installed kinds' renderer halves, by `KindCore.order`. The same array until a kind registers, so a list built from
 * it keeps its identity for a React subscription.
 */
declare function kindRendererPacks(): readonly KindRendererPack[];
/** The installed kinds that Home and the New Connection picker list as connections, in kind order. */
declare function listedKindPacks(): readonly KindRendererPack[];
/** Whether `id` is an installed kind that is no connection to the user (`KindRendererPack.isListedAsConnection`). */
declare const isUnlistedKind: (id: RemoteKindId) => boolean;
/** The installed kinds the navigator lists as a root of their own (remote hosts). */
declare function navigatorKindPacks(): readonly (KindRendererPack & {
    readonly navigatorRoot: NavigatorRootDef;
})[];
/** Whether `id` is an installed kind the navigator lists as a root. */
declare function isNavigatorKind(id: string): boolean;
/** The window `id` an installed kind opens over the app, if one does. */
declare function kindAppWindow(id: string): AppWindowDef | undefined;
/** Every window the installed kinds open over the app, with its id, in kind order. */
declare function kindAppWindows(): readonly (AppWindowDef & {
    readonly id: string;
})[];
/** The installed kinds' Settings pages, in kind order. */
declare function kindSettingsPages(): readonly SettingsPageDef[];
/** The installed kinds a database connection can be tunnelled through, in kind order, each with its source. */
declare function tunnelSourcePacks(): readonly (KindRendererPack & {
    readonly tunnelSource: TunnelSourceDef;
})[];
/** The installed kinds the launcher lists beside the databases' tree (clusters), in kind order. */
declare function launcherKindPacks(): readonly (KindRendererPack & {
    readonly launcher: LauncherKindDef;
})[];

export { isNavigatorKind, isUnlistedKind, kindAppWindow, kindAppWindows, kindRendererPack, kindRendererPacks, kindSettingsPages, launcherKindPacks, listedKindPacks, navigatorKindPacks, registerKindRendererPack, tunnelSourcePacks };
export type { KindRendererPack };
