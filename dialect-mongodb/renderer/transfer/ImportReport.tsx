// How an import is going, and how it ended: what is written, what is not, and what nobody knows.

import { useState } from 'react';
import { showSaveFileDialog, writeLocalFile } from '@host/renderer/files';
import { Button } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';
import {
  MAX_LISTED_REJECTIONS,
  type MongoImportCounts,
  type MongoImportResult,
  type RejectedDocument
} from '@ext/dialect-mongodb/shared/transfer/ops';
import { countOf, Note, ProgressBar, Warnings } from './TransferParts';
import type { JobRun } from './useMongoJob';

const SHOWN_REJECTIONS = 200;

const COUNTS = [
  { key: 'written', label: 'Written', tone: 'text-success' },
  { key: 'skipped', label: 'Skipped', tone: 'text-text-primary' },
  { key: 'rejected', label: 'Rejected', tone: 'text-error' },
  { key: 'unconfirmed', label: 'Unconfirmed', tone: 'text-warning-text' }
] as const;

const TITLES: Readonly<Record<MongoImportResult['outcome'], string>> = {
  finished: 'The import is finished.',
  stopped: 'The import was stopped. What was written stays.',
  failed: 'The import ended early. What was written stays.'
};

function Counts({ counts }: { readonly counts: MongoImportCounts }) {
  return (
    <dl className="m-0 grid grid-cols-4 gap-2">
      {COUNTS.map(({ key, label, tone }) => (
        <div
          key={key}
          className="border-border-subtle bg-bg-surface flex flex-col rounded border px-2.5 py-1.5"
        >
          <dt className="text-text-secondary text-xs">{label}</dt>
          <dd
            data-testid={`mongo-import-${key}`}
            className={`text-md m-0 font-semibold ${counts[key] === 0 ? 'text-text-muted' : tone}`}
          >
            {counts[key].toLocaleString('en')}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const NOTHING_YET = { written: 0, skipped: 0, rejected: 0, unconfirmed: 0 };

export function ImportReport({
  run,
  collection
}: {
  readonly run: Exclude<JobRun<'mongo.import'>, { kind: 'idle' }>;
  readonly collection: string;
}) {
  if (run.kind === 'running') {
    const { progress } = run;
    const share =
      progress && progress.totalBytes > 0 ? progress.bytesRead / progress.totalBytes : 0;
    return (
      <div className="flex flex-col gap-3" data-testid="mongo-import-running">
        <ProgressBar label="Import" share={share} />
        <Counts counts={progress ?? NOTHING_YET} />
      </div>
    );
  }
  if (run.kind === 'failed') {
    return (
      <Note tone="error" testId="mongo-import-failed">
        {run.hadBegun
          ? `The import ended without a report, so some documents may have been written: ${run.message}`
          : `Nothing was imported: ${run.message}`}
      </Note>
    );
  }
  const { result } = run;
  return (
    <div className="flex flex-col gap-3" data-testid="mongo-import-report">
      <p className="text-text-primary m-0 text-sm" role="status">
        {TITLES[result.outcome]}
      </p>
      <Counts counts={result} />
      {result.message !== undefined && (
        <Note tone="error" testId="mongo-import-message">
          {result.message}
        </Note>
      )}
      {result.unconfirmedLines && (
        <Note tone="warning" testId="mongo-import-unconfirmed-lines">
          The server never said what became of {countOf(result.unconfirmed, 'document')} between
          lines {result.unconfirmedLines.from} and {result.unconfirmedLines.to}. They may or may not
          be in the collection: look before you import them again.
        </Note>
      )}
      <Warnings warnings={result.warnings} />
      {result.rejections.length > 0 && <Rejections result={result} collection={collection} />}
    </div>
  );
}

function Rejections({
  result,
  collection
}: {
  readonly result: MongoImportResult;
  readonly collection: string;
}) {
  const { rejections, rejected } = result;
  const [saving, setSaving] = useState<{ note: string; isError: boolean }>();
  const save = async () => {
    try {
      const path = await showSaveFileDialog({
        defaultPath: `${collection.replace(/[\\/:*?"<>|]/g, '_')}-rejected.txt`,
        filters: [{ name: 'Text', extensions: ['txt'] }]
      });
      if (!path) return;
      await writeLocalFile(path, rejectionsText(rejections));
      setSaving({ note: `Saved to ${path}`, isError: false });
    } catch (err) {
      setSaving({ note: `The list could not be saved: ${errorMessage(err)}`, isError: true });
    }
  };
  return (
    <section className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <h3 className="text-text-secondary m-0 text-xs font-medium">Rejected documents</h3>
        <Button
          className="ml-auto"
          variant="secondary"
          size="sm"
          data-testid="mongo-import-save-rejected"
          onClick={() => void save()}
        >
          Save list…
        </Button>
      </div>
      <div className="border-border-subtle max-h-56 overflow-auto rounded border">
        <table
          className="w-full table-fixed border-collapse text-xs"
          data-testid="mongo-import-rejections"
        >
          <thead>
            <tr className="text-text-secondary bg-bg-surface text-left">
              <th className="w-40 px-2 py-1 font-medium">Line</th>
              <th className="px-2 py-1 font-medium">Reason</th>
            </tr>
          </thead>
          <tbody>
            {rejections.slice(0, SHOWN_REJECTIONS).map((rejection, at) => (
              <tr key={at} className="border-border-subtle border-t align-top">
                <td className="text-text-secondary px-2 py-1 font-mono">{placeText(rejection)}</td>
                <td className="text-text-primary px-2 py-1 break-words select-text">
                  {rejection.reason}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rejected > SHOWN_REJECTIONS && (
        <Note>
          The first {SHOWN_REJECTIONS} are shown; the saved list has{' '}
          {rejected > MAX_LISTED_REJECTIONS
            ? `the first ${MAX_LISTED_REJECTIONS.toLocaleString('en')}`
            : 'all of them'}
          .
        </Note>
      )}
      {saving && <Note tone={saving.isError ? 'error' : 'plain'}>{saving.note}</Note>}
    </section>
  );
}

/** In an array on one line, the line alone would not find the document. */
function placeText({ line, place }: RejectedDocument): string {
  return place === undefined ? String(line) : `${line}, document ${place}`;
}

/** One line per document. */
export function rejectionsText(rejections: readonly RejectedDocument[]): string {
  return rejections
    .map(rejection => `Line ${placeText(rejection)}: ${rejection.reason.replace(/\s+/g, ' ')}\n`)
    .join('');
}
