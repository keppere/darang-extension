import type { DatabaseCheck } from '@ext/http/shared/collection.types';
import { DATABASE_OPERATOR_TEXTS } from '@ext/http/shared/checks/checkTexts';
import {
  DATABASE_MEASURES,
  DATABASE_OPERATORS,
  MAX_DATABASE_WAIT_MS
} from '@ext/http/shared/replyEntries';
import { Select } from '@host/renderer/ui';
import { QueryFields } from '@ext/http/renderer/database/QueryFields';

const MEASURE_TEXTS = { 'row-count': 'Number of rows', 'first-value': 'First value' } as const;
const WAITS_MS = [0, 1000, 2000, 5000, 10_000, 30_000, MAX_DATABASE_WAIT_MS];

interface DatabaseCheckFieldsProps {
  check: DatabaseCheck;
  onChange: (check: DatabaseCheck) => void;
}

/** What is looked at in what the query finds, and how it is compared. */
export function DatabaseMeasureFields({ check, onChange }: DatabaseCheckFieldsProps) {
  return (
    <>
      <div className="w-36 shrink-0">
        <Select
          size="sm"
          aria-label="What to look at in the database"
          value={check.measure}
          options={DATABASE_MEASURES.map(value => ({ value, label: MEASURE_TEXTS[value] }))}
          onChange={({ target }) => {
            const measure = DATABASE_MEASURES.find(known => known === target.value);
            if (measure) onChange({ ...check, measure });
          }}
        />
      </div>
      <div className="w-36 shrink-0">
        <Select
          size="sm"
          aria-label="How to compare it"
          value={check.operator}
          options={DATABASE_OPERATORS.map(value => ({
            value,
            label: DATABASE_OPERATOR_TEXTS[value]
          }))}
          onChange={({ target }) => {
            const operator = DATABASE_OPERATORS.find(known => known === target.value);
            if (operator) onChange({ ...check, operator });
          }}
        />
      </div>
    </>
  );
}

/** Where the query is asked, for how long, and the query itself. */
export function DatabaseQueryFields({ check, onChange }: DatabaseCheckFieldsProps) {
  const { waitMs = 0 } = check;
  const waits = WAITS_MS.includes(waitMs) ? WAITS_MS : [...WAITS_MS, waitMs].sort((a, b) => a - b);
  return (
    <div className="flex flex-col gap-1 pr-8 pl-7">
      <QueryFields
        of="the check"
        query={{
          connectionId: check.connectionId,
          database: check.database,
          sql: check.query.text
        }}
        placeholder="SELECT id FROM orders WHERE id = :orderId"
        onChange={({ connectionId, database, sql }) =>
          onChange({ ...check, connectionId, database, query: { ...check.query, text: sql } })
        }
      />
      <div className="flex items-center gap-2">
        <span className="text-text-secondary text-xs whitespace-nowrap">Ask again for</span>
        <div className="w-28 shrink-0">
          <Select
            size="sm"
            aria-label="How long to ask the database again"
            value={String(waitMs)}
            options={waits.map(ms => ({
              value: String(ms),
              label: ms === 0 ? 'No time' : `${ms / 1000} s`
            }))}
            onChange={({ target }) =>
              onChange({ ...check, waitMs: Number(target.value) || undefined })
            }
          />
        </div>
      </div>
      <p className="text-text-muted m-0 text-xs">
        Write <code>:name</code> for a variable. The query can only read.
      </p>
    </div>
  );
}
