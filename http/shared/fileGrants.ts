import type { HttpBody } from './collection.types';

/** A file the user picked on this device for one request. */
export interface FileGrant {
  requestId: string;
  path: string;
}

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
 * The files a request names that the user has not picked for it here. A collection can come from someone else, so a path
 * in it is no permission. Paths compare exactly, and hold no variables.
 */
export function ungrantedFiles(
  requestId: string,
  body: HttpBody | undefined,
  grants: readonly FileGrant[]
): string[] {
  const granted = new Set(
    grants.filter(grant => grant.requestId === requestId).map(grant => grant.path)
  );
  return filesOf(body).filter(path => path === '' || !granted.has(path));
}
