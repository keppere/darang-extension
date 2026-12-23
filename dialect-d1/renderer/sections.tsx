// ──────────────────────────────────────────────
// Sections of a Cloudflare D1 connection.
// ──────────────────────────────────────────────

import { Button, Checkbox, Input } from '@host/renderer/ui';
import {
  Note,
  SectionHeading,
  type DbDraft,
  type SectionProps
} from '@host/renderer/connectionDialog';

type Props = SectionProps<DbDraft>;

export function D1ConnectionSection({ draft, patch, errors }: Props) {
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Connection" />
      <Input
        label="API token"
        type="password"
        value={draft.apiToken ?? ''}
        onChange={e => patch({ apiToken: e.target.value })}
        hint="Needs D1 Read to browse and D1 Edit to change data. Without an Account ID it also needs Account Settings: Read, to find its accounts."
        error={errors.apiToken}
        autoFocus
      />
      <Input
        label="Account ID (optional)"
        value={draft.accountId ?? ''}
        onChange={e => patch({ accountId: e.target.value })}
        hint="Leave empty to use every account the token can see. Fill it to use that account only."
        error={errors.accountId}
      />
      {draft.databaseId && (
        <Note tone="warning">
          <span className="flex flex-1 flex-wrap items-center justify-between gap-2">
            <span>
              This connection was saved pinned to one database (<code>{draft.databaseId}</code>).
              Remove the pin to see every database in the account.
            </span>
            <Button type="button" size="sm" onClick={() => patch({ databaseId: undefined })}>
              Remove pin
            </Button>
          </span>
        </Note>
      )}
      <span className="field__hint">
        Every database the token can reach shows in the explorer. Pick which ones under Databases.
      </span>
    </div>
  );
}

export function D1ExplorerSection({ draft, patch }: Props) {
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Explorer" />
      <Checkbox
        label="Show internal objects (sqlite_sequence, _cf_KV, auto-indexes)"
        checked={!!draft.showSystemObjects}
        onChange={e => patch({ showSystemObjects: e.target.checked })}
      />
    </div>
  );
}
