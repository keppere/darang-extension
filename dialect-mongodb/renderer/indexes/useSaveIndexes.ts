import { useEffect, useRef, useState } from 'react';
import { hostDialogs } from '@host/renderer/dialogs';
import {
  changeProblem,
  changeRowId,
  changesOf,
  deletesAtOnce,
  saveSteps,
  type IndexChange
} from '@ext/dialect-mongodb/shared/indexChanges';
import { readIndexForm } from '@ext/dialect-mongodb/shared/indexForm';
import type { MongoIndex } from '@ext/dialect-mongodb/shared/indexOps';
import { readSearchIndexForm } from '@ext/dialect-mongodb/shared/searchIndexForm';
import type { MongoSearchIndexOutcome } from '@ext/dialect-mongodb/shared/searchIndexOps';
import { errorMessage } from '@shared/utils/errors';
import type { MongoCollectionRef } from '../collectionTabs';
import { callMongo } from '../mongo.api';
import { changeIndexes, indexChanges } from './indexChanges.store';

/** Saves what the tab holds, one command after the other. What fails stays with its reason. */
export function useSaveIndexes(
  tabId: string,
  target: MongoCollectionRef,
  indexes: readonly MongoIndex[],
  onSaved: () => void
) {
  /** What the server answered that is no failure and still has to be said. */
  const [notes, setNotes] = useState<readonly string[]>([]);
  const running = useRef<AbortController>(undefined);
  useEffect(() => () => running.current?.abort(), []);

  const save = async () => {
    const changes = indexChanges(tabId);
    if (changes.isSaving || changes.list.length === 0) return;
    changeIndexes(tabId, { type: 'tried' });
    const wrong = changes.list.find(change => changeProblem(change) !== undefined);
    if (wrong) {
      const isSearch = wrong.kind === 'createSearch' || wrong.kind === 'editSearch';
      changeIndexes(tabId, { type: 'showSearch', isSearch });
      changeIndexes(tabId, { type: 'open', id: changeRowId(wrong) });
      return;
    }
    changeIndexes(tabId, { type: 'saving' });
    setNotes([]);
    const controller = new AbortController();
    running.current = controller;
    const { signal } = controller;
    const failed = new Set<string>();
    const said: string[] = [];
    try {
      if (!(await confirmChanges(target, changes.list))) return;
      for (const { change, after } of saveSteps(changes, indexes)) {
        const { id } = change;
        try {
          if (signal.aborted) throw new Error('Not saved, because the save was stopped.');
          if (after.some(drop => failed.has(drop))) {
            throw new Error('Not built, because the index in its way was not dropped.');
          }
          const note = await send(target, change, signal);
          if (note) said.push(note);
          changeIndexes(tabId, { type: 'saved', id });
        } catch (err) {
          failed.add(id);
          changeIndexes(tabId, { type: 'failed', id, problem: errorMessage(err) });
        }
      }
      setNotes(said);
      // Also after a failure: the index may be gone.
      onSaved();
    } finally {
      changeIndexes(tabId, { type: 'saveEnded' });
    }
  };
  return { notes, save, stop: () => running.current?.abort() };
}

/** Asks before what cannot be taken back. */
async function confirmChanges(
  { database, collection }: MongoCollectionRef,
  list: readonly IndexChange[]
): Promise<boolean> {
  const on = `"${database}.${collection}"`;
  const names = (dropped: readonly { readonly index: string }[]) =>
    dropped.map(({ index }) => `"${index}"`).join(', ');
  const drops = changesOf({ list }, 'drop');
  if (drops.length > 0) {
    const isSure = await hostDialogs.confirm({
      title: drops.length === 1 ? 'Drop Index' : `Drop ${drops.length} Indexes`,
      message:
        `Drop ${names(drops)} of ${on}? Queries that use ${drops.length === 1 ? 'it' : 'them'} get slower. ` +
        'Hiding an index first shows what that does, without building it again.',
      confirmText: 'Drop',
      isDangerous: true
    });
    if (!isSure) return false;
  }
  const searchDrops = changesOf({ list }, 'dropSearch');
  if (searchDrops.length > 0) {
    const isSure = await hostDialogs.confirm({
      title: searchDrops.length === 1 ? 'Drop Search Index' : 'Drop Search Indexes',
      message:
        `Drop ${names(searchDrops)} of ${on}? ` +
        `Searches that use ${searchDrops.length === 1 ? 'it' : 'them'} then find nothing, without an error.`,
      confirmText: 'Drop',
      isDangerous: true
    });
    if (!isSure) return false;
  }
  return !list.some(deletesAtOnce) || confirmExpiryNow({ database, collection });
}

export function confirmExpiryNow({
  database,
  collection
}: Pick<MongoCollectionRef, 'database' | 'collection'>): Promise<boolean> {
  return hostDialogs.confirm({
    title: 'Delete Documents by Their Date',
    message:
      `With 0 seconds, MongoDB deletes every document of "${database}.${collection}" as soon as the date in the field has passed. ` +
      'Those with a date in the past are deleted within about a minute, and cannot be brought back.',
    confirmText: 'Create Index',
    isDangerous: true
  });
}

/** Resolves to what has to be said although it worked. */
async function send(
  { connectionId, database, collection }: MongoCollectionRef,
  change: IndexChange,
  signal: AbortSignal
): Promise<string | undefined> {
  const target = { database, collection };
  switch (change.kind) {
    case 'create': {
      const typed = readIndexForm(change.form);
      if (!typed.ok) return undefined;
      const request = { ...target, ...typed.request };
      const { name, existed } = await callMongo(connectionId, 'mongo.createIndex', request, {
        signal
      });
      return existed ? `The same index is there already: ${name}` : undefined;
    }
    case 'setHidden': {
      const { index, isHidden } = change;
      await callMongo(connectionId, 'mongo.setIndexHidden', { ...target, index, isHidden });
      return undefined;
    }
    case 'drop': {
      const { index } = change;
      const { wasGone } = await callMongo(connectionId, 'mongo.dropIndex', { ...target, index });
      return wasGone ? goneNote(index) : undefined;
    }
    case 'createSearch':
    case 'editSearch': {
      const typed = readSearchIndexForm(change.form);
      if (!typed.ok) return undefined;
      const { definitionEjson } = typed.request;
      if (change.kind === 'createSearch') {
        const request = { ...target, ...typed.request };
        return outcomeNote(
          await callMongo(connectionId, 'mongo.createSearchIndex', request, { signal })
        );
      }
      const { index, previousEjson } = change;
      if (definitionEjson === previousEjson) return undefined;
      const request = { ...target, index, definitionEjson, previousEjson };
      return outcomeNote(
        await callMongo(connectionId, 'mongo.updateSearchIndex', request, { signal })
      );
    }
    case 'dropSearch': {
      const { index } = change;
      const dropped = await callMongo(connectionId, 'mongo.dropSearchIndex', { ...target, index });
      return dropped.kind === 'gone' ? goneNote(index) : outcomeNote(dropped);
    }
    default:
      return change satisfies never;
  }
}

const goneNote = (index: string) => `The index "${index}" was already gone.`;

function outcomeNote(outcome: MongoSearchIndexOutcome): string | undefined {
  if (outcome.kind === 'failed') throw new Error(outcome.message);
  return outcome.kind === 'unknown' ? outcome.message : undefined;
}
