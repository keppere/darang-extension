import { errorCode, errorMessage } from '@shared/utils/errors';

const FILE_PROBLEMS: ReadonlyMap<unknown, string> = new Map([
  ['ENOENT', 'The file, or the folder it was in, is no longer there.'],
  ['EACCES', 'You have no permission for this file or its folder.'],
  ['EPERM', 'You have no permission for this file or its folder.'],
  ['EISDIR', 'A folder has this name. Choose another name for the file.'],
  ['EROFS', 'The disk can only be read.'],
  ['EBUSY', 'Another program is using this file.'],
  ['ENOSPC', 'The disk is full.']
]);

/** What went wrong with a file, in words. The system's own text names the call and, for an export, a temporary file. */
export function fileErrorText(err: unknown): string {
  return FILE_PROBLEMS.get(errorCode(err)) ?? errorMessage(err);
}
