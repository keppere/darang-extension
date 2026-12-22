import { DialectId } from '@shared/types/connection.types';
import { DialectCore } from '@host/shared/dialects';
import { Disposable } from '@host/shared/registry';
import { DialectUi, DialectEditorUi, DialectResultsUi, DialectConnectionUi, DialectIcon } from '@host/renderer/dialects';
import { DatabaseChildDef } from '@host/renderer/navigatorRoots';
import { DialectProvider } from '@host/renderer/telemetry';

/** Everything a dialect package gives the renderer (docs/RUNTIME_EXTENSIONS_PLAN.md K5). */
interface DialectRendererPack {
    readonly core: DialectCore;
    readonly ui: DialectUi;
    readonly editor: DialectEditorUi;
    readonly results: DialectResultsUi;
    readonly connection: DialectConnectionUi;
    readonly icon: DialectIcon;
    readonly telemetry: DialectProvider;
    /** Optional leaf rows added under each database in the navigator, before database tools. */
    readonly databaseChildren?: readonly DatabaseChildDef[];
}
/**
 * Registers the pack's renderer halves and its core. Registering the same pack again is a no-op (see the core's); a pack
 * with the same core object replaces the earlier one (tests register stand-ins first; two packages never share a core).
 */
declare function registerDialectRendererPack(pack: DialectRendererPack): Disposable;
/** The renderer halves of the installed dialect `id`, or undefined when it is not installed. */
declare function dialectRendererPack(id: DialectId): DialectRendererPack | undefined;

export { dialectRendererPack, registerDialectRendererPack };
export type { DialectRendererPack };
