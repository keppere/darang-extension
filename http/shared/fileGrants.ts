import { certificateFilesOf, type HttpNetworkSettings } from './environment';
import type { HttpBody } from './collection.types';
import type { RequestProblem } from './send.types';

/** Also of a path from another system: collections travel. */
export const baseNameOf = (path: string): string => path.slice(path.search(/[^/\\]*$/));

/** The certificate files of an environment that nobody picked for it here. Environments sync, and so do these paths. */
export const ungrantedCertificates = (
  network: HttpNetworkSettings,
  granted: readonly string[]
): string[] => certificateFilesOf(network).filter(path => !granted.includes(path));

/** The same as problems of a request. */
export const certificateProblems = (
  network: HttpNetworkSettings,
  granted: readonly string[]
): RequestProblem[] =>
  ungrantedCertificates(network, granted).map(path => ({
    kind: 'file-not-picked',
    path,
    place: 'environment'
  }));

/** The files a body would send. An empty path is a field whose file was not chosen yet. */
export function filesOf(body: HttpBody | undefined): string[] {
  if (!body) return [];
  switch (body.kind) {
    case 'file':
      return [body.path];
    case 'multipart':
      return body.parts.flatMap(part =>
        part.kind === 'file' && part.enabled !== false ? [part.path] : []
      );
    case 'json':
    case 'text':
    case 'form':
    case 'unsupported':
      return [];
    default:
      return body satisfies never;
  }
}

/**
 * The files a body names that the user has not picked for this request here. A collection can come from someone else, so
 * a path in it is no permission. Paths compare exactly, and hold no variables.
 */
export function ungrantedFiles(body: HttpBody | undefined, granted: readonly string[]): string[] {
  return [...new Set(filesOf(body))].filter(path => path === '' || !granted.includes(path));
}
