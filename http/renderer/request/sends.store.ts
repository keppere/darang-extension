import { useMemo } from 'react';
import { create } from 'zustand';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import type { HttpAsk, HttpSendOutcome, HttpSendRequest } from '@ext/http/shared/send.types';
import { confirmChange, ensureListed, environmentToConfirm } from './confirmChange';
import { ensureScriptsAllowed } from './scripts/allowScripts';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';

/** A request that is shown somewhere, in its collection or on its own. */
export interface RequestRef {
  collectionId: string;
  requestId: string;
}

export type SendResult = Exclude<HttpSendOutcome, { kind: 'ask' | 'cancelled' }>;

/** What became of a request. The last result stays while the next send runs, and after one that was cancelled. */
export interface RequestSend {
  readonly running?: {
    readonly sendId: string;
    readonly startedAt: number;
    readonly environmentId?: string;
    /** Nothing more is sent until this is answered. */
    readonly ask?: HttpAsk;
  };
  readonly ended?: {
    readonly result: SendResult;
    readonly environmentId?: string;
    readonly endedAt: number;
  };
}

const log = rootLog.child('http-sends');
const IDLE: RequestSend = {};

const useSendsStore = create<{ sends: Readonly<Record<string, RequestSend>> }>(() => ({
  sends: {}
}));

const keyOf = ({ collectionId, requestId }: RequestRef): string => `${collectionId}/${requestId}`;

const getSend = (key: string): RequestSend => useSendsStore.getState().sends[key] ?? IDLE;

const setSend = (key: string, send: RequestSend): void =>
  useSendsStore.setState(({ sends }) => ({ sends: { ...sends, [key]: send } }));

export function useRequestSend({ collectionId, requestId }: RequestRef): RequestSend {
  const key = useMemo(() => keyOf({ collectionId, requestId }), [collectionId, requestId]);
  return useSendsStore(s => s.sends[key] ?? IDLE);
}

/** What came of the last send of a request, for right after `startSend`. */
export const lastResult = (ref: RequestRef): SendResult | undefined =>
  getSend(keyOf(ref)).ended?.result;

function discardBody(result: HttpSendOutcome | undefined): void {
  if (result?.kind !== 'reply') return;
  void bestEffort(httpApi.discard([result.reply.replyId]), 'discard a reply', log);
}

/** Takes an outcome over, unless its request was let go of or is being sent anew. */
function settle(key: string, sendId: string, outcome: HttpSendOutcome): void {
  const { running, ended } = getSend(key);
  if (running?.sendId !== sendId) {
    discardBody(outcome);
    if (outcome.kind === 'ask') void bestEffort(httpApi.cancel(sendId), 'cancel a request', log);
    return;
  }
  switch (outcome.kind) {
    case 'ask':
      setSend(key, { ended, running: { ...running, ask: outcome.ask } });
      return;
    case 'cancelled':
      setSend(key, { ended });
      return;
    default:
      discardBody(ended?.result);
      setSend(key, {
        ended: { result: outcome, environmentId: running.environmentId, endedAt: Date.now() }
      });
  }
}

const failure = (err: unknown): HttpSendOutcome => ({
  kind: 'failed',
  message: errorMessage(err),
  hops: []
});

/** Requests that were told to be sent and are not yet. Each has a mark of its own, so that a dropped one is known. */
const starting = new Map<string, symbol>();

type Sending = Omit<HttpSendRequest, 'sendId'>;

/**
 * Sends a request, unless it is being sent already, or the user keeps it from production or its scripts from running.
 * `complete` does what must wait for those answers, and gives the request as it is then sent; its error is shown as the
 * result. What comes of it is in `useRequestSend`.
 */
export async function startSend(
  ref: RequestRef,
  request: Sending,
  complete?: () => Promise<Sending>
): Promise<void> {
  const key = keyOf(ref);
  if (getSend(key).running || starting.has(key)) return;
  const mark = Symbol(key);
  const isWanted = () => starting.get(key) === mark;
  starting.set(key, mark);
  let sending = request;
  try {
    await ensureListed(request);
    const environment = environmentToConfirm(request);
    if (environment && !(await confirmChange(environment, request))) return;
    if (!isWanted() || !(await ensureScriptsAllowed([request], 'send')) || !isWanted()) return;
    if (complete) sending = await complete();
    if (!isWanted()) return;
  } catch (err) {
    if (isWanted()) refuseSend(ref, errorMessage(err));
    return;
  } finally {
    if (isWanted()) starting.delete(key);
  }
  const { environmentId } = sending;
  const sendId = crypto.randomUUID();
  const { ended } = getSend(key);
  setSend(key, { ended, running: { sendId, startedAt: Date.now(), environmentId } });
  settle(key, sendId, await httpApi.send({ ...sending, sendId }).catch(failure));
}

export async function answerSend(
  ref: RequestRef,
  answer: { isAllowed: boolean; shouldRemember?: boolean }
): Promise<void> {
  const key = keyOf(ref);
  const { running, ended } = getSend(key);
  if (!running?.ask) return;
  const { sendId } = running;
  setSend(key, { ended, running: { ...running, ask: undefined } });
  settle(key, sendId, await httpApi.answer({ sendId, ...answer }).catch(failure));
  // It now lists one more address.
  if (answer.isAllowed && answer.shouldRemember) await useEnvironmentsStore.getState().load();
}

/** Says why a request was not sent, where its reply would be. */
function refuseSend(ref: RequestRef, message: string): void {
  const key = keyOf(ref);
  const { running, ended } = getSend(key);
  if (running) return;
  discardBody(ended?.result);
  setSend(key, { ended: { result: { kind: 'failed', message, hops: [] }, endedAt: Date.now() } });
}

export function cancelSend(ref: RequestRef): void {
  const key = keyOf(ref);
  const { running, ended } = getSend(key);
  starting.delete(key);
  if (!running) return;
  setSend(key, { ended });
  void bestEffort(httpApi.cancel(running.sendId), 'cancel a request', log);
}

/** Lets go of what the requests of a collection got back: of all of them, or of `requestIds`. */
export function dropSends(collectionId: string, requestIds?: ReadonlySet<string>): void {
  const { sends } = useSendsStore.getState();
  const isDropped = (key: string): boolean =>
    requestIds
      ? [...requestIds].some(requestId => key === keyOf({ collectionId, requestId }))
      : key.startsWith(keyOf({ collectionId, requestId: '' }));
  for (const key of starting.keys()) if (isDropped(key)) starting.delete(key);
  const dropped = Object.entries(sends).filter(([key]) => isDropped(key));
  if (dropped.length === 0) return;
  for (const [, { running, ended }] of dropped) {
    if (running) void bestEffort(httpApi.cancel(running.sendId), 'cancel a request', log);
    discardBody(ended?.result);
  }
  useSendsStore.setState({
    sends: Object.fromEntries(Object.entries(sends).filter(([key]) => !isDropped(key)))
  });
}
