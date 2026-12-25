import { useMemo, type ReactNode } from 'react';
import { loadCloudDocuments } from '@host/renderer/cloudDocuments';
import { log as rootLog } from '@host/renderer/log';
import { Button, LogoLoader } from '@host/renderer/ui';
import { collectionSize } from '@ext/http/shared/collectionDocument';
import { flushCollection } from './collectionAutosave';
import { useCollectionsStore, type OpenCollection } from './collections.store';

const log = rootLog.child('http-collections');

export interface CollectionGateProps {
  collectionId: string;
  children: (entry: OpenCollection) => ReactNode;
}

function Notice({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div
      role="status"
      data-testid="http-collection-notice"
      className="border-border bg-bg-surface flex shrink-0 items-center justify-between gap-2 border-b px-4 py-1.5 text-xs"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-error shrink-0 font-medium">{title}</span>
        <span className="text-text-secondary truncate" title={text}>
          {text}
        </span>
      </div>
      {children}
    </div>
  );
}

const SIZE_NOTICES = {
  'near-limit': { title: 'Almost full', text: 'A larger collection will stop syncing.' },
  'too-large': {
    title: 'Too large to sync',
    text: 'It is saved on this device only. Split it into two collections.'
  }
} as const;

/** Shows a view of a collection once it is loaded, with what keeps it from being saved or synced above it. */
export function CollectionGate({ collectionId, children }: CollectionGateProps) {
  const entry = useCollectionsStore(s => s.open[collectionId]);
  const problem = useCollectionsStore(s => s.problems[collectionId]);
  const baseText = entry?.baseText;
  // It counts the bytes of the whole text, which changes with a save and not with every letter typed.
  const sizeState = useMemo(
    () => (baseText === undefined ? 'ok' : collectionSize(baseText).state),
    [baseText]
  );

  if (!entry && problem === undefined) {
    return (
      <div className="flex h-full items-center justify-center">
        <LogoLoader />
      </div>
    );
  }
  if (!entry) {
    return (
      <div
        role="alert"
        data-testid="http-collection-problem"
        className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm"
      >
        <span className="text-text-primary font-medium">Could not open this collection</span>
        <span className="text-text-secondary max-w-md">{problem}</span>
        <Button variant="secondary" size="sm" onClick={() => void loadCloudDocuments()}>
          Try again
        </Button>
      </div>
    );
  }

  const retry = () => {
    flushCollection(collectionId).catch(err => {
      log.error('Retrying to save a collection failed', err, { collectionId });
    });
  };
  return (
    <div className="bg-bg-app flex h-full min-h-0 flex-col">
      {entry.saveError !== undefined && (
        <Notice title="Not saved" text={entry.saveError}>
          <Button variant="secondary" size="sm" onClick={retry}>
            Retry
          </Button>
        </Notice>
      )}
      {sizeState !== 'ok' && <Notice {...SIZE_NOTICES[sizeState]} />}
      {children(entry)}
    </div>
  );
}
