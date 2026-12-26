import { mkdir, rm, rmdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { bestEffort } from '@shared/utils/async';
import { errorCode, errorMessage } from '@shared/utils/errors';
import type { Logger } from '@shared/utils/logger';
import { isSameJson, parseCollection } from '@ext/http/shared/collectionDocument';
import { compareSnapshots, withoutParent } from '@ext/http/shared/folder/compareSnapshots';
import { COLLECTION_FILE, isReadme, nameKey } from '@ext/http/shared/folder/fileNames';
import type {
  FolderChange,
  FolderChoices,
  FolderDirection,
  FolderPick,
  FolderPlan,
  FolderSecret
} from '@ext/http/shared/folder/folder.types';
import { mergeSnapshots, type MergedSnapshots } from '@ext/http/shared/folder/mergeSnapshots';
import { EMPTY_FOLDER, planWrite, type WritePlan } from '@ext/http/shared/folder/planWrite';
import { directoryOf, readFolder, type FolderContents } from '@ext/http/shared/folder/readFolder';
import {
  COLLECTION_KEY,
  contentOf,
  emptySnapshot,
  nameOf,
  snapshotOf,
  withDevicePaths,
  type Snapshot
} from '@ext/http/shared/folder/snapshot';
import { findPlacesOfSecrets } from '@ext/http/shared/transfer/exportedSecrets';
import { writeProblemText } from '@ext/http/shared/fileProblem';
import { writeWholeFile } from '../wholeFile';
import { hasCollection, looksLikeItem, onDisk, scanFolder, type FolderScan } from './scanFolder';

export interface CollectionText {
  name: string;
  content: string;
}

export interface PlanFolderParams {
  planId: string;
  /** From the link main keeps, or the system's dialog. */
  root: string;
  direction: FolderDirection;
  /** What both sides had at the last write or read. */
  base?: CollectionText;
  collection?: CollectionText;
  choices: FolderChoices;
}

/** The window shows one at a time, and asks for a new one with every choice. */
const MAX_PLANS = 2;
/** As many as a person looks through in a list. */
const MAX_SHOWN = 200;
const MAX_PROBLEMS = 20;
const MAX_EXAMPLES = 5;

interface KeptPlan {
  root: string;
  direction: FolderDirection;
  scan: FolderScan;
  merged: MergedSnapshots;
  darang: Snapshot;
  folder: Snapshot;
  secrets: readonly FolderSecret[];
  files?: WritePlan;
  /** The collection as it was given, with the paths of this device. */
  content?: string;
}

const textOf = (snapshot: Snapshot): CollectionText => ({
  name: nameOf(snapshot),
  content: contentOf(snapshot)
});

/** The keys of what `after` has and `before` has not, or has differently. */
function newKeys(before: Snapshot, after: Snapshot): Set<string> {
  const keys = new Set<string>();
  if (!isSameJson(before.header, after.header)) keys.add(COLLECTION_KEY);
  for (const [id, item] of after.items) {
    const old = before.items.get(id);
    if (!old || !isSameJson(withoutParent(old), withoutParent(item))) keys.add(id);
  }
  return keys;
}

function secretsIn(snapshot: Snapshot, keys: ReadonlySet<string>): FolderSecret[] {
  const parsed = parseCollection(contentOf(snapshot));
  if (!parsed.ok) throw new Error('This collection cannot be checked for credentials.');
  return findPlacesOfSecrets(parsed.collection).filter(({ itemId }) =>
    keys.has(itemId ?? COLLECTION_KEY)
  );
}

async function readDisk(
  scan: FolderScan,
  direction: FolderDirection
): Promise<{ ok: true; contents: FolderContents } | { ok: false; problems: string[] }> {
  const others = scan.texts.map(({ path }) => path);
  // A write starts a collection in a folder that has none; a read of one would delete everything here.
  if (!hasCollection(scan)) {
    const taken = [...others, ...scan.foreign].find(path => nameKey(path) === COLLECTION_FILE);
    if (taken !== undefined) {
      return {
        ok: false,
        problems: [`${taken} is not a file of Darang's, and has the name of one. Rename it.`]
      };
    }
    if (direction === 'write' && !scan.texts.some(({ text }) => looksLikeItem(text))) {
      return scan.problems.length > 0
        ? { ok: false, problems: scan.problems }
        : { ok: true, contents: { ...EMPTY_FOLDER, others } };
    }
    return {
      ok: false,
      problems: [
        ...scan.problems,
        `${COLLECTION_FILE} is missing. It may be on another branch, or the collection was never written here.`
      ]
    };
  }
  const read = readFolder(scan.texts);
  if (read.ok && scan.problems.length === 0) return read;
  return { ok: false, problems: [...scan.problems, ...(read.ok ? [] : read.problems)] };
}

/** Compares collections with folders of files, and writes them. It runs beside the requests: neither main nor the window reads what is in a file. */
export class FolderDesk {
  private readonly plans = new Map<string, KeptPlan>();

  constructor(private readonly log: Logger) {}

  /** What a folder holds, before it is linked. */
  async inspect(root: string): Promise<Pick<FolderPick, 'holds' | 'examples'>> {
    const scan = await scanFolder(root);
    if (hasCollection(scan)) return { holds: 'collection', examples: [] };
    const others = [...scan.texts.map(({ path }) => path), ...scan.foreign].filter(
      path => !isReadme(path)
    );
    return {
      holds: others.length === 0 ? 'nothing' : 'other-files',
      examples: others.slice(0, MAX_EXAMPLES)
    };
  }

  async plan({
    planId,
    root,
    direction,
    base,
    collection,
    choices
  }: PlanFolderParams): Promise<FolderPlan> {
    const scan = await scanFolder(root);
    const disk = await readDisk(scan, direction);
    if (!disk.ok) {
      return {
        kind: 'problems',
        problems: disk.problems.slice(0, MAX_PROBLEMS),
        problemCount: disk.problems.length
      };
    }
    const snapshotIn = (text: CollectionText | undefined): Snapshot =>
      text ? snapshotOf(text.name, text.content) : emptySnapshot();
    const darang = snapshotIn(collection);
    const folder = disk.contents.snapshot;
    // A folder without a collection was not emptied by someone: it starts anew.
    const isNew = !disk.contents.files.has(COLLECTION_KEY);
    const sides = { base: isNew ? emptySnapshot() : snapshotIn(base), darang, folder };
    const merged = mergeSnapshots(sides, choices);
    const target = merged.snapshot;

    let files: WritePlan | undefined;
    let changes: readonly FolderChange[];
    let pendingCount: number;
    let keys: Set<string>;
    if (direction === 'write') {
      files = planWrite(target, disk.contents, scan.foreign);
      changes = files.changes;
      pendingCount = compareSnapshots(darang, target).length;
      keys = new Set(files.writes.map(({ key }) => key));
    } else {
      changes = compareSnapshots(darang, target);
      pendingCount = compareSnapshots(folder, target).length;
      keys = newKeys(darang, target);
    }
    const secrets = secretsIn(target, keys);
    this.keep(planId, {
      root,
      direction,
      scan,
      merged,
      darang,
      folder,
      secrets,
      files,
      content: collection?.content
    });
    const leftAlone = [...scan.foreign, ...disk.contents.others].filter(path => !isReadme(path));
    return {
      kind: 'plan',
      planId,
      name: nameOf(target),
      changes: changes.slice(0, MAX_SHOWN),
      changeCount: changes.length,
      conflicts: merged.conflicts,
      secrets,
      leftAlone: leftAlone.slice(0, MAX_EXAMPLES),
      leftAloneCount: leftAlone.length,
      notes: merged.reordered.map(
        label => `${label}: both sides changed the order of what is in it. Darang's order is kept.`
      ),
      pendingCount
    };
  }

  private keep(planId: string, plan: KeptPlan): void {
    this.plans.set(planId, plan);
    for (const id of this.plans.keys()) {
      if (this.plans.size <= MAX_PLANS) break;
      this.plans.delete(id);
    }
  }

  private decided(planId: string, direction: FolderDirection): KeptPlan {
    const plan = this.plans.get(planId);
    if (!plan || plan.direction !== direction) {
      throw new Error('These changes are out of date. Look at them again.');
    }
    if (plan.merged.conflicts.some(({ choice }) => choice === undefined)) {
      throw new Error('Choose which side to keep for each conflict first.');
    }
    return plan;
  }

  async write(planId: string, acceptedSecrets: readonly string[]): Promise<void> {
    const { root, scan, files, secrets } = this.decided(planId, 'write');
    const open = secrets.find(({ key }) => !acceptedSecrets.includes(key));
    if (open) throw new Error(`Nothing was written: ${open.label} holds a credential.`);
    const { texts, foreign, leftovers, problems } = await scanFolder(root);
    if (problems.length > 0 || !isSameJson([texts, foreign], [scan.texts, scan.foreign])) {
      throw new Error('The folder has changed meanwhile. Look at the changes again.');
    }
    for (const path of leftovers) {
      await bestEffort(rm(onDisk(root, path), { force: true }), 'remove a partial file', this.log);
    }
    const { writes = [], removals = [] } = files ?? {};
    for (const [index, { path, text }] of writes.entries()) {
      try {
        await mkdir(dirname(onDisk(root, path)), { recursive: true });
        await writeWholeFile(onDisk(root, path), [text]);
      } catch (err) {
        const before =
          index === 0 ? '' : ` ${index} of ${writes.length} files were written before.`;
        throw new Error(`${path} was not written. ${writeProblemText(err)}${before}`, {
          cause: err
        });
      }
    }
    // After the writes: a stop in between leaves a request twice, which the next read says, and never none.
    for (const path of removals) {
      try {
        await rm(onDisk(root, path), { force: true });
      } catch (err) {
        throw new Error(
          `Everything was written, but ${path} could not be removed. Remove it yourself. ${writeProblemText(err)}`,
          { cause: err }
        );
      }
    }
    await this.removeEmptied(root, removals);
  }

  /** The directories of folders that are gone, from the inside out. One that holds something else stays. */
  private async removeEmptied(root: string, removals: readonly string[]): Promise<void> {
    const directories = new Set<string>();
    for (const path of removals) {
      for (let at = directoryOf(path); at !== ''; at = directoryOf(at.slice(0, -1))) {
        directories.add(at);
      }
    }
    for (const directory of [...directories].sort((a, b) => b.length - a.length)) {
      await rmdir(onDisk(root, directory.slice(0, -1))).catch((err: unknown) => {
        const isExpected = ['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(errorCode(err) ?? '');
        if (!isExpected) this.log.warn('an empty folder stays', { error: errorMessage(err) });
      });
    }
  }

  /** The collection a read ends in. */
  take(planId: string): CollectionText {
    const { merged, content } = this.decided(planId, 'read');
    const { snapshot } = merged;
    return textOf(content === undefined ? snapshot : withDevicePaths(snapshot, content));
  }

  /**
   * What the next comparison starts from, once this is done: the side that was not written to, since the other one has all
   * of it now. What it does not have yet of the other side is then a change of that one.
   */
  settled(planId: string): CollectionText {
    const plan = this.plans.get(planId);
    if (!plan) throw new Error('These changes are out of date. Look at them again.');
    return textOf(plan.direction === 'write' ? plan.darang : plan.folder);
  }
}
