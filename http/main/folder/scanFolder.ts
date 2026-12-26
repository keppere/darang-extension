import { readdir } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { join } from 'node:path';
import { errorCode, errorMessage } from '@shared/utils/errors';
import { COLLECTION_FILE, FILE_EXTENSION, FOLDER_FILE } from '@ext/http/shared/folder/fileNames';
import { MAX_FOLDER_DEPTH } from '@ext/http/shared/folder/planWrite';
import type { FolderText } from '@ext/http/shared/folder/readFolder';
import { MAX_IMPORT_BYTES, MAX_IMPORT_ITEMS } from '@ext/http/shared/transfer/bounds';
import { readWholeFile } from '../wholeFile';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** What is looked at in a directory that is no folder of the collection. */
const MAX_PEEKED = 20;
const MAX_PEEKED_BYTES = 256 * 1024;

/** What the folder holds. Paths have `/` between the names on every system. */
export interface FolderScan {
  /** The YAML files at the top and in every folder of the collection. */
  texts: FolderText[];
  /** Files and directories that are not read. Hidden ones are not looked at at all. */
  foreign: string[];
  /** What a write that was stopped left behind. */
  leftovers: string[];
  problems: string[];
}

export const onDisk = (root: string, path: string): string => join(root, ...path.split('/'));

/** As `writeWholeFile` names what it writes first. */
const LEFTOVER = /\.yaml\.[0-9a-f]{8}\.part$/;

export const looksLikeItem = (text: string): boolean => /^kind:/m.test(text) && /^id:/m.test(text);

/** Not a link: those can lead out of the folder, and are never followed. */
const isYamlFile = (entry: Dirent): boolean =>
  entry.isFile() && entry.name.endsWith(FILE_EXTENSION);

async function listOf(root: string, directory: string): Promise<Dirent[]> {
  const entries = await readdir(onDisk(root, directory), { withFileTypes: true });
  return entries
    .filter(({ name }) => !name.startsWith('.'))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

export async function scanFolder(root: string): Promise<FolderScan> {
  const scan: FolderScan = { texts: [], foreign: [], leftovers: [], problems: [] };
  let size = 0;

  async function textOf(path: string): Promise<string | undefined> {
    try {
      const bytes = await readWholeFile(onDisk(root, path), MAX_FILE_BYTES, 'limit of 5 MB');
      size += bytes.length;
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (err) {
      const reason = err instanceof TypeError ? 'It is not text in UTF-8.' : errorMessage(err);
      scan.problems.push(`${path} cannot be read. ${reason}`);
      return undefined;
    }
  }

  /** A folder whose own file got lost would otherwise look like requests that were deleted. */
  async function peek(directory: string, entries: readonly Dirent[]): Promise<void> {
    for (const { name } of entries.filter(isYamlFile).slice(0, MAX_PEEKED)) {
      // What cannot be read here is somebody else's, and no reason to stop.
      const bytes = await readWholeFile(
        onDisk(root, directory + name),
        MAX_PEEKED_BYTES,
        'largest file that is looked at'
      ).catch(() => undefined);
      if (!bytes || !looksLikeItem(bytes.toString('utf8'))) continue;
      scan.problems.push(
        `${directory}${FOLDER_FILE} is missing, and ${directory}${name} is a request.`
      );
      return;
    }
  }

  async function visit(
    directory: string,
    entries: readonly Dirent[],
    depth: number
  ): Promise<void> {
    if (depth > MAX_FOLDER_DEPTH) {
      scan.problems.push(`${directory} is more than ${MAX_FOLDER_DEPTH} folders deep.`);
      return;
    }
    for (const entry of entries) {
      const path = directory + entry.name;
      if (size > MAX_IMPORT_BYTES)
        throw new Error('The folder holds more than 20 MB of YAML files.');
      if (scan.texts.length > MAX_IMPORT_ITEMS) {
        throw new Error(`The folder holds more than ${MAX_IMPORT_ITEMS} YAML files.`);
      }
      if (isYamlFile(entry)) {
        const text = await textOf(path);
        if (text !== undefined) scan.texts.push({ path, text });
      } else if (entry.isFile() && LEFTOVER.test(entry.name)) {
        scan.leftovers.push(path);
      } else if (entry.isDirectory()) {
        const inside = await listOf(root, path).catch(() => []);
        const isFolder = inside.some(each => each.name === FOLDER_FILE && isYamlFile(each));
        if (isFolder) await visit(`${path}/`, inside, depth + 1);
        else {
          scan.foreign.push(path);
          await peek(`${path}/`, inside);
        }
      } else {
        scan.foreign.push(path);
      }
    }
  }

  let entries: Dirent[];
  try {
    entries = await listOf(root, '');
  } catch (err) {
    const isGone = errorCode(err) === 'ENOENT';
    throw new Error(
      isGone
        ? `The folder ${root} is not there any more.`
        : `The folder cannot be read. ${errorMessage(err)}`,
      { cause: err }
    );
  }
  await visit('', entries, 0);
  return scan;
}

export const hasCollection = ({ texts }: FolderScan): boolean =>
  texts.some(({ path }) => path === COLLECTION_FILE);
