import { errorCode, errorMessage } from '@shared/utils/errors';

/**
 * Why a file could not be written, as a sentence. The system's own words name the unfinished file, which the user never
 * made, and are left out. Takes an error whose code is only in its message too: that is what comes from another process.
 */
export function writeProblemText(err: unknown): string {
  const message = errorMessage(err);
  const [, codeInText, systemWords] = /^(E[A-Z0-9]+): ([^,]+)/.exec(message) ?? [];
  switch (errorCode(err) ?? codeInText) {
    case 'EACCES':
    case 'EPERM':
      return 'You have no permission to write there.';
    case 'ENOENT':
    case 'ENOTDIR':
      return 'The folder it goes into is not there.';
    case 'ENOSPC':
    case 'EDQUOT':
      return 'The disk is full.';
    case 'EROFS':
      return 'The disk is read-only.';
    default:
      return systemWords === undefined ? message : `The system says: ${systemWords}.`;
  }
}
