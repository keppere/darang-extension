import { Disposable } from '@host/shared/registry';
import { RemoteKindId } from '@host/shared/kinds/core';
import { R as RemoteAccess } from '../../chunks/types-Bu3x8roo.js';
import { CreateRemoteAccessResult, AgentTool } from './aiTools.js';
import '@shared/utils/aiDataPolicy';
import '@shared/types/query.types.js';
import '@shared/types/ai.types.js';
import '@shared/types/connection.types';
import '@shared/types/ai.types';
import '@shared/ai/policy/gate';
import '@shared/ai/blocks';
import '@host/main/ai';

/**
 * The access each extension kind gives the assistant, by kind (a remote session). An extension merges its kind in
 * (`declare module '@host/main/ai' { interface RemoteAccessMap { <kind>: <its access> } }`), so its tools get its own
 * access type back from `broker.remote(kind)`.
 */
interface RemoteAccessMap {
}
type RemoteAccessKind = keyof RemoteAccessMap & RemoteKindId;
/** Register how the assistant opens one of the kind's saved items (`ctx.ai.registerAccess`); one per kind. */
declare function registerRemoteAccess<K extends RemoteAccessKind>(kind: K, open: (id: string) => Promise<CreateRemoteAccessResult<RemoteAccessMap[K]>>): Disposable;
/** Open the assistant's access to a saved item of an extension kind; a kind nothing registered is unreachable. */
declare function openRemoteAccess(kind: RemoteKindId, id: string): Promise<CreateRemoteAccessResult<RemoteAccess>>;
/** Register an extension's assistant tools (`ctx.ai.registerTools`), once per extension. */
declare function registerAiTools(extensionId: string, tools: readonly AgentTool[], promptHint?: string): Disposable;
/** Every extension's assistant tools, in registration order. */
declare function extensionAiTools(): AgentTool[];
/** Whether any extension's tool is among `offered`. */
declare function offersExtensionTools(offered: readonly {
    name: string;
}[]): boolean;
/** The prompt paragraphs of the extensions with a tool among `offered`. */
declare function extensionPromptHints(offered: readonly {
    name: string;
}[]): string[];
interface MainAi {
    registerAccess: typeof registerRemoteAccess;
    registerTools(tools: readonly AgentTool[], promptHint?: string): Disposable;
}

export { extensionAiTools, extensionPromptHints, offersExtensionTools, openRemoteAccess, registerAiTools, registerRemoteAccess };
export type { MainAi, RemoteAccessKind, RemoteAccessMap };
