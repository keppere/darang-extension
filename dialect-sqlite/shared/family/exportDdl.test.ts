import { describe, expect, it } from 'vitest';
import type { TriggerDefinition } from '@shared/types/query.types';
import { resolveSqliteTriggerDdl } from './exportDdl';

const ddl = (rawSql: string) => resolveSqliteTriggerDdl({ rawSql } as TriggerDefinition);
const TRIGGER = 'CREATE TRIGGER tr AFTER INSERT ON t BEGIN';

describe('resolveSqliteTriggerDdl', () => {
  it.each([
    [`${TRIGGER} SELECT 1; END`, `${TRIGGER} SELECT 1; END;`],
    [`${TRIGGER} SELECT '--'; END;`, `${TRIGGER} SELECT '--'; END;`],
    [`${TRIGGER} SELECT 1; END /* -- */`, `${TRIGGER} SELECT 1; END /* -- */;`],
    [`${TRIGGER} SELECT 1; END -- done;`, `${TRIGGER} SELECT 1; END -- done;\n;`]
  ])('ends %j once', (stored, expected) => {
    expect(ddl(stored)).toBe(expected);
  });
});
