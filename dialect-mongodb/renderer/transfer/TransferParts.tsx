// What the export and the import dialog share.

import type { ReactNode } from 'react';
import type { MongoExportFormat, MongoFileFormat } from '@ext/dialect-mongodb/shared/transfer/ops';

export const EXPORT_FORMATS: { value: MongoExportFormat['kind']; label: string }[] = [
  { value: 'lines', label: 'EJSON lines' },
  { value: 'array', label: 'JSON array' },
  { value: 'csv', label: 'CSV' }
];

export const IMPORT_FORMATS: { value: MongoFileFormat; label: string }[] = [
  { value: 'lines', label: 'EJSON lines' },
  { value: 'objects', label: 'JSON documents' },
  { value: 'array', label: 'JSON array' },
  { value: 'csv', label: 'CSV' }
];

export const DELIMITERS = [
  { value: ',', label: 'Comma' },
  { value: ';', label: 'Semicolon' },
  { value: '\t', label: 'Tab' },
  { value: '|', label: 'Pipe' }
];

/** The extensions of a file dialog, the one of `format` first. */
export function fileFilters(format: MongoExportFormat['kind']) {
  if (format === 'csv') return [{ name: 'CSV', extensions: ['csv', 'tsv', 'txt'] }];
  return [
    {
      name: 'JSON',
      extensions: format === 'lines' ? ['jsonl', 'ndjson', 'json'] : ['json', 'jsonl', 'ndjson']
    }
  ];
}

const numbers = new Intl.NumberFormat('en');

export function countOf(count: number, noun: string): string {
  return `${numbers.format(count)} ${noun}${count === 1 ? '' : 's'}`;
}

const NOTE_TONES = {
  plain: 'text-text-secondary',
  warning: 'bg-warning-subtle text-text-primary rounded-md px-2.5 py-1.5',
  error: 'bg-error-subtle text-error rounded-md px-2.5 py-1.5'
} as const;

export function Note({
  testId,
  tone = 'plain',
  children
}: {
  readonly testId?: string;
  readonly tone?: keyof typeof NOTE_TONES;
  readonly children: ReactNode;
}) {
  return (
    <p
      data-testid={testId}
      role={tone === 'error' ? 'alert' : undefined}
      className={`m-0 text-xs break-words select-text ${NOTE_TONES[tone]}`}
    >
      {children}
    </p>
  );
}

/** `share` from 0 to 1; without one the bar only shows that something runs. */
export function ProgressBar({ label, share }: { readonly label: string; readonly share?: number }) {
  const percent = share === undefined ? undefined : Math.round(Math.min(share, 1) * 100);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className="bg-bg-hover h-1.5 w-full overflow-hidden rounded-full"
    >
      <div
        className={`bg-accent h-full rounded-full ${percent === undefined ? 'w-1/3 animate-pulse' : ''}`}
        style={percent === undefined ? undefined : { width: `${percent}%` }}
      />
    </div>
  );
}

export function Warnings({ warnings = [] }: { readonly warnings?: readonly string[] }) {
  return warnings.map(warning => (
    <Note key={warning} tone="warning" testId="mongo-transfer-warning">
      {warning}
    </Note>
  ));
}
