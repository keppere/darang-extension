import { methodLabelOf } from '@ext/http/shared/socketRequest';
import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Send, Settings2, Square } from 'lucide-react';
import { useCloudDocuments, useCloudHasLoaded } from '@host/renderer/cloudDocuments';
import type { NotebookBlockProps } from '@host/renderer/notebookBlocks';
import { Button } from '@host/renderer/ui';
import {
  referenceIn,
  withReference,
  type RequestReference
} from '@ext/http/shared/blocks/requestReference';
import { resolveItemEnvironment } from '@ext/http/shared/itemEnvironment';
import { showInCollection } from '../collections/collectionTabs';
import { MethodLabel } from '../collections/MethodLabel';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { LiveLogView } from '../live/LiveLogView';
import { AskPanel } from '../request/AskPanel';
import { forgottenCredential, hasHeldCredentials } from '../request/heldCredentials.store';
import { sendingOf } from '../request/sendingOf';
import {
  answerSend,
  cancelSend,
  stopLive,
  dropSends,
  refuseSend,
  startSend,
  useRequestSend,
  type RequestRef
} from '../request/sends.store';
import { BlockReply } from './BlockReply';
import { RequestReferenceFields } from './RequestReferenceFields';
import { HELD_CREDENTIAL, NO_ENVIRONMENT, savedRequest, type SavedRequest } from './savedRequest';

type Found = Extract<SavedRequest, { kind: 'found' }>;

async function sendBlock(
  blockRef: RequestRef,
  { collection, collectionId, item }: Found,
  environmentId: string | undefined
): Promise<void> {
  const sending = sendingOf(collection, { collectionId, requestId: item.id }, environmentId);
  if (!sending) return;
  const missing =
    forgottenCredential(collectionId, item.id) ??
    (hasHeldCredentials(collectionId, item.id) ? HELD_CREDENTIAL : undefined);
  if (missing !== undefined) refuseSend(blockRef, missing);
  else await startSend(blockRef, sending);
}

/** The name of an environment, once it is known whether it is here. */
function useEnvironmentName(environmentId: string | undefined) {
  const environments = useEnvironmentsStore(s => s.environments);
  const [checkedId, setCheckedId] = useState<string>();
  const name =
    environmentId === undefined ? undefined : findEnvironment(environments, environmentId)?.name;
  const isUnlisted = environmentId !== undefined && name === undefined;
  useEffect(() => {
    if (!isUnlisted) return;
    let isWanted = true;
    void useEnvironmentsStore
      .getState()
      .load()
      .then(() => {
        if (isWanted) setCheckedId(environmentId);
      });
    return () => {
      isWanted = false;
    };
  }, [isUnlisted, environmentId]);
  return { name, isMissing: isUnlisted && checkedId === environmentId };
}

/**
 * What a block sends and got back, under a key of its own: the request's tab and other blocks have theirs. It is let go
 * of with the block, and when the block is about another request.
 */
function useBlockSend({ collectionId, requestId, environmentId }: RequestReference) {
  const [blockId] = useState(() => `block:${crypto.randomUUID()}`);
  const blockRef = useMemo(() => ({ collectionId: blockId, requestId: 'request' }), [blockId]);
  useEffect(() => () => dropSends(blockId), [blockId, collectionId, requestId, environmentId]);
  return { blockRef, ...useRequestSend(blockRef) };
}

/** A saved request in a notebook. The user sends it; nothing else does. */
export function RequestBlock({ config, onConfigChange, isEditable }: NotebookBlockProps) {
  const reference = referenceIn(config);
  const { collectionId, requestId, environmentId } = reference;
  const documents = useCloudDocuments();
  const hasLoaded = useCloudHasLoaded();
  const saved = useMemo(
    () => savedRequest({ collectionId, requestId }, { documents, hasLoaded }),
    [collectionId, requestId, documents, hasLoaded]
  );
  const usedId = useMemo(
    () =>
      saved.kind === 'found'
        ? resolveItemEnvironment(saved.collection, saved.item.id, environmentId).environmentId
        : environmentId,
    [saved, environmentId]
  );
  const environment = useEnvironmentName(usedId);
  const { blockRef, running, ended } = useBlockSend(reference);
  const [isChoosing, setIsChoosing] = useState(false);

  const missing =
    saved.kind === 'missing' ? saved.message : environment.isMissing ? NO_ENVIRONMENT : undefined;
  const send = () => {
    if (saved.kind !== 'found' || missing !== undefined) return;
    setIsChoosing(false);
    void sendBlock(blockRef, saved, environmentId);
  };
  const hasFields = isEditable && (isChoosing || saved.kind === 'not-chosen');

  return (
    <section aria-label="HTTP request" data-testid="http-block" className="flex flex-col">
      <div className="flex min-h-10 flex-wrap items-center gap-2 px-3 py-1.5 text-xs">
        {saved.kind === 'found' ? (
          <>
            <MethodLabel method={methodLabelOf(saved.item.request)} />
            <span className="text-text-primary min-w-0 truncate font-semibold">
              {saved.item.name}
            </span>
            <span className="text-text-secondary min-w-0 truncate">
              {saved.collectionName}
              {usedId === undefined
                ? ''
                : ` · ${environment.name ?? (environment.isMissing ? 'missing environment' : '…')}`}
            </span>
          </>
        ) : (
          <span className="text-text-primary font-semibold">HTTP request</span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {isEditable && saved.kind !== 'not-chosen' && (
            <Button
              variant="icon"
              size="sm"
              icon={<Settings2 size={13} />}
              aria-label="Choose the request"
              title="Choose the request"
              aria-expanded={hasFields}
              onClick={() => setIsChoosing(!isChoosing)}
            />
          )}
          {saved.kind === 'found' && (
            <Button
              variant="icon"
              size="sm"
              icon={<ExternalLink size={13} />}
              aria-label="Edit in its collection"
              title="Edit in its collection"
              onClick={() => showInCollection(saved.collectionId, saved.item.id)}
            />
          )}
          {running ? (
            <Button
              size="sm"
              icon={<Square size={12} />}
              onClick={() => (running.live ? stopLive(blockRef) : cancelSend(blockRef))}
            >
              Stop
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              icon={<Send size={12} />}
              data-testid="http-block-send"
              disabled={saved.kind !== 'found' || missing !== undefined}
              onClick={send}
            >
              Send
            </Button>
          )}
        </div>
      </div>

      {hasFields && (
        <div className="border-border-subtle border-t p-3">
          <RequestReferenceFields
            value={reference}
            onChange={next => {
              // The choice of a request is not the last one: the environment comes after it.
              setIsChoosing(true);
              onConfigChange(withReference(config, next));
            }}
          />
        </div>
      )}
      {missing !== undefined && (
        <p role="note" data-testid="http-block-missing" className="text-warning px-3 pb-3 text-xs">
          {missing} The block is kept as it is.
        </p>
      )}
      {running?.ask && (
        <div className="p-3">
          <AskPanel ask={running.ask} onAnswer={answer => void answerSend(blockRef, answer)} />
        </div>
      )}
      {running && !running.ask && (
        <p role="status" className="text-text-secondary px-3 pb-3 text-xs">
          {running.live
            ? 'Receiving events…'
            : running.askingDatabase === undefined
              ? 'Sending…'
              : `Answered with ${running.askingDatabase}. Asking the database…`}
        </p>
      )}
      {running?.live ? (
        <div className="border-border-subtle flex h-80 flex-col border-t">
          <LiveLogView
            key={running.live.liveId}
            liveId={running.live.liveId}
            nextId={running.live.nextId}
          />
        </div>
      ) : ended ? (
        <div
          className={`border-border-subtle flex h-80 flex-col border-t ${running ? 'opacity-50' : ''}`}
          data-testid="http-block-reply"
        >
          <BlockReply result={ended.result} onSend={send} />
        </div>
      ) : (
        saved.kind === 'found' &&
        missing === undefined &&
        !running && (
          <p className="text-text-secondary px-3 pb-3 text-xs" data-testid="http-block-idle">
            Send the request to see its reply. A reply is not saved in the notebook.
          </p>
        )
      )}
    </section>
  );
}
