import * as _host_shared_registry from '@host/shared/registry';
import { Registration, Disposable } from '@host/shared/registry';
import { ComponentType } from 'react';

interface AppEffectProps {
    readonly authInitialized: boolean;
}
type AppEffectComponent = ComponentType<AppEffectProps>;
interface AppEffectEntry extends Registration {
    readonly id: string;
    readonly Component: AppEffectComponent;
}
declare const appEffectRegistry: _host_shared_registry.Registry<AppEffectEntry>;
/** Register a null-rendering effect component mounted once in `App`. */
declare function registerAppEffect(id: string, Component: AppEffectComponent): Disposable;
/** List all registered app effect components in activation order. */
declare function listAppEffects(): readonly AppEffectEntry[];

export { appEffectRegistry, listAppEffects, registerAppEffect };
export type { AppEffectComponent, AppEffectEntry, AppEffectProps };
