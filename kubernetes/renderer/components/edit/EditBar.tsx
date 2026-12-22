import { Button, Tooltip } from '@host/renderer/ui';

/**
 * The bar over an object page (Overview, YAML or Settings) that holds unsaved edits: how many, what they are, and Discard or Apply….
 * Apply… does not send anything: it opens the review of what the cluster would make of the change. The edits are the same
 * whichever view made them.
 */
export function EditBar({
  count,
  summary,
  conflicts,
  stale,
  invalid,
  onDiscard,
  onApply
}: {
  count: number;
  summary: string[];
  /** Edits whose field the cluster changed after the edit began. */
  conflicts: number;
  /** Edits whose target no longer exists (a container that was renamed or removed). */
  stale: number;
  /** Why the YAML typed in the YAML view cannot be applied (it does not parse); the edits before it are still the draft. */
  invalid?: string;
  onDiscard: () => void;
  onApply: () => void;
}) {
  const shown = summary.slice(0, 8);
  return (
    <div
      role="region"
      aria-label="Unsaved changes"
      className="bg-bg-elevated border-border flex shrink-0 flex-col gap-1 border-b px-4 py-2"
    >
      <div className="flex items-center gap-2 text-xs">
        <Tooltip
          content={
            <div className="flex flex-col gap-0.5">
              {shown.map((line, index) => (
                <span key={`${index}:${line}`} className="font-mono text-[11px]">
                  {line}
                </span>
              ))}
              {summary.length > shown.length && (
                <span>… and {summary.length - shown.length} more</span>
              )}
            </div>
          }
        >
          <span className="text-text-primary font-medium">
            {count > 0
              ? `${count} unsaved change${count === 1 ? '' : 's'}`
              : 'The YAML has unsaved text'}
          </span>
        </Tooltip>
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" onClick={onDiscard}>
            Discard
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={onApply}
            disabled={!!invalid || count === 0 || stale >= count}
          >
            Apply…
          </Button>
        </div>
      </div>
      {invalid && (
        <div role="alert" className="text-error text-[11px]">
          {invalid}
        </div>
      )}
      {conflicts > 0 && (
        <div className="text-warning text-[11px]">
          The cluster changed {conflicts === 1 ? 'a value' : `${conflicts} values`} after you
          started editing {conflicts === 1 ? 'it' : 'them'}; saving puts your value there.
        </div>
      )}
      {stale > 0 && (
        <div className="text-warning text-[11px]">
          {stale === 1 ? 'One change points' : `${stale} changes point`} at something that is no
          longer in the object, and will not be saved.
        </div>
      )}
    </div>
  );
}
