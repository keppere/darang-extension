import { useMemo } from 'react';
import { create } from 'zustand';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import type { HttpAsk, HttpSendOutcome, HttpSendRequest } from '@ext/http/shared/send.types';
import { confirmChange, environmentToConfirm } from './confirmChange';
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
function settle(
  key: string,
  sendId: string,
  outcome: HttpSendOutcome,
  environmentId?: string
): void {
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
      setSend(key, { ended: { result: outcome, environmentId, endedAt: Date.now() } });
  }
}

const failure = (err: unknown): HttpSendOutcome => ({
  kind: 'failed',
  message: errorMessage(err),
  hops: []
});

/** Requests whose question about production is open: a second Ctrl+Enter must not ask again. */
const beingConfirmed = new Set<string>();

async function isConfirmed(
  key: string,
  environment: HttpEnvironmentSummary,
  request: Omit<HttpSendRequest, 'sendId'>
): Promise<boolean> {
  if (beingConfirmed.has(key)) return false;
  beingConfirmed.add(key);
  try {
    return await confirmChange(environment, request);
  } finally {
    beingConfirmed.delete(key);
  }
}

/**
 * Sends a request, unless it is being sent already, or the user keeps it from production. What comes of it is in
 * `useRequestSend`.
 */
export async function startSend(
  ref: RequestRef,
  request: Omit<HttpSendRequest, 'sendId'>
): Promise<void> {
  const key = keyOf(ref);
  if (getSend(key).running) return;
  const environment = environmentToConfirm(request);
  if (environment && !(await isConfirmed(key, environment, request))) return;
  const { running, ended } = getSend(key);
  if (running) return;
  const sendId = crypto.randomUUID();
  setSend(key, { ended, running: { sendId, startedAt: Date.now() } });
  const outcome = await httpApi.send({ ...request, sendId }).catch(failure);
  settle(key, sendId, outcome, request.environmentId);
}

export async function answerSend(
  ref: RequestRef,
  environmentId: string | undefined,
  answer: { isAllowed: boolean; shouldRemember?: boolean }
): Promise<void> {
  const key = keyOf(ref);
  const { running, ended } = getSend(key);
  if (!running?.ask) return;
  const { sendId, startedAt } = running;
  setSend(key, { ended, running: { sendId, startedAt } });
  const outcome = await httpApi.answer({ sendId, ...answer }).catch(failure);
  settle(key, sendId, outcome, environmentId);
  // It now lists one more address.
  if (answer.shouldRemember) await useEnvironmentsStore.getState().load();
}

/** Says why a request was not sent, where its reply would be. */
export function refuseSend(ref: RequestRef, message: string): void {
  const key = keyOf(ref);
  const { running, ended } = getSend(key);
  if (running) return;
  discardBody(ended?.result);
  setSend(key, { ended: { result: { kind: 'failed', message, hops: [] }, endedAt: Date.now() } });
}

export function cancelSend(ref: RequestRef): void {
  const key = keyOf(ref);
  const { running, ended } = getSend(key);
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
