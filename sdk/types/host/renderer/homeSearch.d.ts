import { DbEnvironment } from '@shared/types/connection.types';

/** The words an environment goes by on screen: its id, its name and its tab label (`production`, `PROD`). */
declare function environmentWords(environment: DbEnvironment | undefined): string[];
declare function includesQuery(values: ReadonlyArray<string | undefined>, query: string): boolean;

export { environmentWords, includesQuery };
