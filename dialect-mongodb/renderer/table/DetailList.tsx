import type { ReactNode } from 'react';

export interface Detail {
  readonly label: string;
  /** Absent details are left out. */
  readonly value: ReactNode;
}

/** The facts of one row, in the drawer. */
export function DetailList({ details }: { readonly details: readonly Detail[] }) {
  const shown = details.filter(
    ({ value }) => value !== undefined && value !== '' && value !== false
  );
  return (
    <dl className="divide-border m-0 flex flex-col divide-y text-xs">
      {shown.map(({ label, value }, at) => (
        <div key={at} className="flex gap-3 px-3 py-2">
          <dt className="text-text-secondary w-32 shrink-0">{label}</dt>
          <dd className="text-text-primary m-0 min-w-0 flex-1 wrap-anywhere select-text">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A text with its own line breaks, under its name. */
export function DetailText({ label, text }: { readonly label: string; readonly text: string }) {
  return (
    <section className="flex flex-col gap-1.5 px-3 py-2 text-xs">
      <h3 className="text-text-secondary m-0 text-xs font-normal">{label}</h3>
      <pre className="text-text-primary m-0 font-mono wrap-anywhere whitespace-pre-wrap select-text">
        {text}
      </pre>
    </section>
  );
}

/** What can be done with the row, above its facts. */
export function DetailActions({ children }: { readonly children: ReactNode }) {
  return (
    <div className="border-border-subtle flex flex-wrap items-center gap-2 border-b px-3 py-2">
      {children}
    </div>
  );
}
