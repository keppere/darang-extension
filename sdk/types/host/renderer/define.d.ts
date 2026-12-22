import { ExtensionManifest, RendererExtension } from '@host/shared/extension';
import { ExtensionSharedContribution } from '@host/shared/sharedContributions';
import { DialectRendererPack } from '@host/renderer/dialectPacks';
import { KindRendererPack } from '@host/renderer/kindPacks';
import { RendererContext } from '@host/renderer/lifecycle';

/** A database dialect: its renderer halves (the pack), every one of them required, plus an optional `activate`. */
interface DialectRendererDefinition extends DialectRendererPack {
    kind: 'dialect';
    /** Runs after the dialect pack is registered (for registering tab kinds, listeners, etc.). */
    activate?(ctx: RendererContext): void;
}
/** A connection kind: everything it adds to the window, registered before anything `activate` does. */
interface KindRendererDefinition {
    kind: 'connection-kind';
    manifest: ExtensionManifest;
    pack: KindRendererPack;
    activate?(ctx: RendererContext): void;
}
/** An extension that only adds features: shared metadata and what `activate` registers (tabs, launcher apps, …). */
interface FeatureRendererDefinition {
    kind: 'feature';
    manifest: ExtensionManifest;
    shared?: ExtensionSharedContribution;
    activate(ctx: RendererContext): void;
}
type RendererDefinition = DialectRendererDefinition | KindRendererDefinition | FeatureRendererDefinition;
/** The dialect's renderer entry; `pack` is what it registers (the test registries read it). */
declare function defineRendererExtension(definition: DialectRendererDefinition): RendererExtension<RendererContext> & {
    readonly pack: DialectRendererPack;
};
declare function defineRendererExtension(definition: KindRendererDefinition | FeatureRendererDefinition): RendererExtension<RendererContext>;

export { defineRendererExtension };
export type { DialectRendererDefinition, FeatureRendererDefinition, KindRendererDefinition, RendererDefinition };
