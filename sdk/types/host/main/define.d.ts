import { ExtensionManifest, MainExtension } from '@host/shared/extension';
import { DialectCore } from '@host/shared/dialects';
import { KindCore } from '@host/shared/kinds/core';
import { ExtensionSharedContribution } from '@host/shared/sharedContributions';
import { DialectMain } from '@host/main/dialects';
import { D as DialectMainPack } from '../../chunks/dialectPacks-IgNfFOnb.js';
import { MainContext } from '@host/main/lifecycle';

/** The parts of an extension entry every kind may add. */
interface MainEntryHooks {
    /** What else the extension sets up (IPC handlers, tunnels, assistant tools, …) once the host has registered the rest. */
    activate?(ctx: MainContext): void | Promise<void>;
    deactivate?(): void | Promise<void>;
}
/**
 * A database dialect: its core (also in the other processes) and what main needs of it (export, files, AI profile).
 * `activate` runs after the dialect is registered (its IPC handlers, which call its ops through `ctx.dialects.callOp`).
 */
interface DialectMainDefinition extends MainEntryHooks {
    kind: 'dialect';
    core: DialectCore;
    main: DialectMain;
}
/** A connection kind (remote hosts, clusters): its core is registered before anything else `activate` does. */
interface KindMainDefinition extends MainEntryHooks {
    kind: 'connection-kind';
    manifest: ExtensionManifest;
    core: KindCore;
}
/** An extension that only adds features: shared metadata (document kind, AI, launcher) and whatever `activate` sets up. */
interface FeatureMainDefinition extends MainEntryHooks {
    kind: 'feature';
    manifest: ExtensionManifest;
    shared?: ExtensionSharedContribution;
}
type MainDefinition = DialectMainDefinition | KindMainDefinition | FeatureMainDefinition;
/** The dialect's main entry; `pack` is what it registers (the test registries read it). */
declare function defineMainExtension(definition: DialectMainDefinition): MainExtension<MainContext> & {
    readonly pack: DialectMainPack;
};
declare function defineMainExtension(definition: KindMainDefinition | FeatureMainDefinition): MainExtension<MainContext>;

export { defineMainExtension };
export type { DialectMainDefinition, FeatureMainDefinition, KindMainDefinition, MainDefinition };
