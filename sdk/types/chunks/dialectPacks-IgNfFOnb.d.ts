import { DialectCore } from '@host/shared/dialects';
import { DialectMain } from '@host/main/dialects';

/** What a dialect package gives the main process (docs/RUNTIME_EXTENSIONS_PLAN.md K5). */
interface DialectMainPack {
    readonly core: DialectCore;
    readonly main: DialectMain;
}

export type { DialectMainPack as D };
