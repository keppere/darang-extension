import type { DetailPart, DetailRow } from '@ext/http/shared/requestDetail';

function Row({ name, value, isOff, isHeld }: DetailRow) {
  return (
    <div
      className={`flex gap-3 font-mono ${isOff ? 'opacity-50' : ''}`}
      title={isOff ? 'Off: it is not sent' : undefined}
      data-off={isOff || undefined}
    >
      <dt
        className={
          value === undefined
            ? 'text-text-primary'
            : 'text-text-secondary w-40 shrink-0 break-words'
        }
      >
        {name || '(no name)'}
      </dt>
      {isHeld && (
        <dd className="text-text-muted min-w-0 flex-1 font-sans">
          A value was typed here. It is not saved in the collection.
        </dd>
      )}
      {value !== undefined && !isHeld && (
        <dd className="text-text-primary min-w-0 flex-1 break-all whitespace-pre-wrap">{value}</dd>
      )}
    </div>
  );
}

/** What a request holds, to read. */
export function RequestDetail({ parts }: { parts: readonly DetailPart[] }) {
  return parts.map(({ label, rows, text, note }) => (
    <section
      key={label}
      aria-label={label}
      className="border-border-subtle flex flex-col gap-1.5 border-t pt-3"
    >
      <h3 className="text-text-muted font-medium">{label}</h3>
      {rows && (
        <dl className="flex flex-col gap-1">
          {rows.map(row => (
            <Row key={row.id} {...row} />
          ))}
        </dl>
      )}
      {text !== undefined && (
        <pre className="text-text-primary bg-bg-surface max-h-80 overflow-auto rounded p-2 font-mono break-words whitespace-pre-wrap">
          {text || 'Empty'}
        </pre>
      )}
      {note !== undefined && <p className="text-text-muted">{note}</p>}
    </section>
  ));
}
