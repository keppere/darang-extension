import { getCloudSyncState, loadCloudDocuments } from '@host/renderer/cloudDocuments';
import { log as rootLog } from '@host/renderer/log';
import type { WidgetSourceDef } from '@host/renderer/widgetSources';
import { bestEffort } from '@shared/utils/async';
import { listPathIn, referenceIn } from '@ext/http/shared/blocks/requestReference';
import { chartValue } from '@ext/http/shared/tableValues';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';
import { forgottenCredential, hasHeldCredentials } from '../request/heldCredentials.store';
import { sendingOf, type Sending } from '../request/sendingOf';
import { gridOfRows } from '../response/table/gridOfRows';
import { rememberLists } from './knownLists.store';
import { rowsProblem } from './rowsProblem';
import { HELD_CREDENTIAL, NO_ENVIRONMENT, savedRequest } from './savedRequest';

const log = rootLog.child('http-widgets');

async function hasEnvironment(environmentId: string): Promise<boolean> {
  const isListed = () =>
    findEnvironment(useEnvironmentsStore.getState().environments, environmentId) !== undefined;
  if (!isListed()) await useEnvironmentsStore.getState().load();
  return isListed();
}

/** A widget cannot ask, so it sends only where its own environment says. */
function otherEnvironment({ environmentId = '', chosen }: Sending): string {
  const { environments } = useEnvironmentsStore.getState();
  const name = findEnvironment(environments, environmentId)?.name;
  const who =
    chosen?.source.kind === 'folder'
      ? `The folder “${chosen.source.name}” of this request`
      : 'This request';
  return name === undefined
    ? `${who} names an environment that is not on this device, so the widget did not send it.`
    : `${who} names the environment “${name}”, which is not the one of this widget, so it was not sent. Choose “${name}” for the widget.`;
}

/** The rows of a saved request's reply. Every reason not to have them is an error, whose message the widget shows. */
export const readWidgetRows: WidgetSourceDef['read'] = async (config, { signal, maxRows }) => {
  const reference = referenceIn(config);
  const path = listPathIn(config);
  if (!getCloudSyncState().hasLoaded) await loadCloudDocuments();
  const { documents } = getCloudSyncState();
  const saved = savedRequest(reference, { documents, hasLoaded: true });
  if (saved.kind === 'missing') throw new Error(saved.message);
  if (saved.kind !== 'found') throw new Error('Choose a request for this widget.');
  const { environmentId } = reference;
  if (environmentId === undefined) throw new Error('Choose an environment for this widget.');
  if (!(await hasEnvironment(environmentId))) throw new Error(NO_ENVIRONMENT);
  const { collectionId, collection, item } = saved;
  if (hasHeldCredentials(collectionId, item.id)) throw new Error(HELD_CREDENTIAL);
  const forgotten = forgottenCredential(collectionId, item.id);
  if (forgotten !== undefined) throw new Error(forgotten);
  const sending = sendingOf(collection, { collectionId, requestId: item.id }, environmentId);
  if (!sending) throw new Error('Choose a request for this widget.');
  if (sending.environmentId !== environmentId) throw new Error(otherEnvironment(sending));
  signal.throwIfAborted();

  const sendId = crypto.randomUUID();
  const stop = () => void bestEffort(httpApi.cancel(sendId), 'cancel a request', log);
  signal.addEventListener('abort', stop, { once: true });
  try {
    // Its checks, captures and scripts are left out: a refresh must not replace a value that was captured by hand.
    const { request, requestId, collectionVariables, values } = sending;
    const outcome = await httpApi.readRows({
      sendId,
      environmentId,
      request,
      requestId,
      collectionVariables,
      values,
      path,
      maxRows
    });
    if (outcome.kind === 'reply' && outcome.table?.ok) {
      rememberLists(reference, outcome.table.lists);
    }
    const problem = rowsProblem(outcome, path);
    if (problem !== undefined || outcome.kind !== 'reply' || !outcome.table?.ok) {
      throw new Error(problem ?? 'The reply has no rows.');
    }
    const { table, duration } = outcome;
    return {
      ...gridOfRows(table, chartValue),
      executionTimeMs: Math.round(duration),
      truncated: table.rows.length < table.rowCount,
      totalRows: table.rowCount
    };
  } finally {
    signal.removeEventListener('abort', stop);
  }
};
