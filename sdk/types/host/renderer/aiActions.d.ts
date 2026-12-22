import * as _host_shared_registry from '@host/shared/registry';
import { Registration, Disposable } from '@host/shared/registry';
import { ExtensionAppAction, AIActionResult, AIToolDomain } from '@shared/types/ai.types';

interface ExtensionAiRunContext {
    readonly activeTab?: {
        readonly id: string;
    };
    readonly connId: string;
    readonly db?: string;
}
type ExtensionAiOutcome = 'cancelled' | AIActionResult | void;
interface AiActionHandler<K extends ExtensionAppAction['type'] = ExtensionAppAction['type']> {
    describe(action: Extract<ExtensionAppAction, {
        type: K;
    }>): string;
    sqlThatWillRun?(action: Extract<ExtensionAppAction, {
        type: K;
    }>, ctx?: ExtensionAiRunContext): string[];
    run(action: Extract<ExtensionAppAction, {
        type: K;
    }>, ctx: ExtensionAiRunContext): Promise<ExtensionAiOutcome>;
}
interface RegisteredAiAction extends Registration {
    readonly id: ExtensionAppAction['type'];
    readonly domain: AIToolDomain;
    readonly handler: {
        describe(action: ExtensionAppAction): string;
        sqlThatWillRun?(action: ExtensionAppAction, ctx?: ExtensionAiRunContext): string[];
        run(action: ExtensionAppAction, ctx: ExtensionAiRunContext): Promise<ExtensionAiOutcome>;
    };
}
declare const aiActionRegistry: _host_shared_registry.Registry<RegisteredAiAction>;
/** Register a renderer-side handler for one extension `AppAction['type']`. */
declare function registerAiAction<K extends ExtensionAppAction['type']>(type: K, handler: AiActionHandler<K>): Disposable;
/** Look up a registered extension AI action entry by action type. */
declare function getRegisteredAiAction(type: string): RegisteredAiAction | undefined;
/** List all registered extension AI action entries. */
declare function listRegisteredAiActions(): readonly RegisteredAiAction[];

export { aiActionRegistry, getRegisteredAiAction, listRegisteredAiActions, registerAiAction };
export type { AiActionHandler, ExtensionAiOutcome, ExtensionAiRunContext, RegisteredAiAction };
