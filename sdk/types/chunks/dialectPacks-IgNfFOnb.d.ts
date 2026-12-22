import { DialectCore } from '@host/shared/dialects';
import { DialectMain } from '@host/main/dialects';

/** What a dialect package gives the main process. */
interface DialectMainPack {
    readonly core: DialectCore;
    readonly main: DialectMain;
}

export type { DialectMainPack as D };
