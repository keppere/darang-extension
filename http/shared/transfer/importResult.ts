import type {
  HttpCollection,
  HttpRequestTemplate,
  HttpVariable
} from '@ext/http/shared/collection.types';
import type { SecretValue } from '@ext/http/shared/environment';
import { EXAMPLE_LIMITS } from '@ext/http/shared/examples';

export interface ImportedEnvironment {
  name: string;
  variables: HttpVariable[];
}

export interface OpenApiEnvironment {
  name: string;
  baseUrl: string;
  variables: HttpVariable[];
}

export interface ImportedScript {
  listen: string;
  text: string;
}

export type ImportNote =
  | { kind: 'secrets-moved'; count: number }
  | { kind: 'shell-expansion'; count: number }
  | { kind: 'file-path-cleared'; count: number }
  | { kind: 'connection-option'; name: string }
  | { kind: 'unknown-option'; name: string }
  | { kind: 'invalid-option-value'; name: string }
  | { kind: 'unsupported-auth'; name: string; count?: number }
  | { kind: 'unsupported-body'; name: string; count?: number }
  | { kind: 'scripts-kept'; count: number }
  | { kind: 'examples-left-out'; count: number }
  | { kind: 'example-bodies-cut'; count: number }
  | { kind: 'example-bodies-left-out'; count: number }
  | { kind: 'graphql-converted'; count: number }
  | { kind: 'disabled-secrets-skipped'; count: number }
  | { kind: 'credentials-in-body'; count: number }
  | { kind: 'secret-renamed'; from: string; to: string }
  | { kind: 'only-first-command' }
  | { kind: 'data-dropped'; count: number }
  | { kind: 'remote-reference'; count: number }
  | { kind: 'relative-server-url'; count: number }
  | { kind: 'server-override'; count: number }
  | { kind: 'cookie-parameter'; count: number }
  | { kind: 'unsupported-security-scheme'; name: string; count?: number }
  | { kind: 'servers-skipped'; count: number }
  | { kind: 'bodies-left-empty'; count: number }
  | { kind: 'parameters-skipped'; count: number }
  | { kind: 'security-scheme-dropped'; name: string; count?: number };

export type ExportNote =
  | { kind: 'oauth2-omitted' }
  | { kind: 'unsupported-auth-omitted' }
  /** Its credential is computed for each request. */
  | { kind: 'signed-sign-in-omitted' }
  | { kind: 'unsupported-body-omitted' }
  | { kind: 'unsupported-parts-omitted'; count: number }
  | { kind: 'basic-username-colon' }
  | { kind: 'multipart-part-name-equals'; name: string }
  | { kind: 'content-type-dropped'; name: string }
  | { kind: 'header-dropped'; name: string }
  | { kind: 'restricted-header-omitted'; name: string }
  | { kind: 'unsupported-items-skipped'; count: number }
  | { kind: 'folders-flattened'; count: number }
  | { kind: 'checks-omitted'; count: number }
  | { kind: 'sockets-omitted'; count: number }
  /** Of a request written as code. */
  | { kind: 'scripts-not-run' }
  /** The request has its own values for these variables, which stay names. */
  | { kind: 'own-values'; names: readonly string[] }
  | { kind: 'own-environments-omitted'; count: number }
  /** The command takes them to an address the environment does not list. */
  | { kind: 'secrets-to-other-origin'; origin: string; names: readonly string[] };

export type CollectionImportResult =
  | {
      ok: true;
      /** What the file calls the collection; empty when it does not say. */
      name: string;
      collection: HttpCollection;
      secrets: SecretValue[];
      notes: ImportNote[];
    }
  | { ok: false; message: string };

export type RequestImportResult =
  | { ok: true; request: HttpRequestTemplate; secrets: SecretValue[]; notes: ImportNote[] }
  | { ok: false; message: string };

export type EnvironmentImportResult =
  | { ok: true; environment: ImportedEnvironment; secrets: SecretValue[]; notes: ImportNote[] }
  | { ok: false; message: string };

export type OpenApiImportResult =
  | {
      ok: true;
      /** What the file calls itself, or ''. */
      name: string;
      collection: HttpCollection;
      environments: OpenApiEnvironment[];
      secrets: SecretValue[];
      notes: ImportNote[];
    }
  | { ok: false; message: string };

export type ImportResult =
  CollectionImportResult | RequestImportResult | EnvironmentImportResult | OpenApiImportResult;

export type CurlExportResult =
  { ok: true; command: string; notes: ExportNote[] } | { ok: false; message: string };

export interface CollectionExportResult {
  json: string;
  notes: ExportNote[];
}

function plural(count: number, singular: string, pluralWord: string): string {
  return count === 1 ? `1 ${singular}` : `${count} ${pluralWord}`;
}

/** Turns a structured import note into a plain-language sentence for the user. */
export function importNoteText(note: ImportNote): string {
  switch (note.kind) {
    case 'secrets-moved':
      return `Moved ${plural(note.count, 'secret', 'secrets')} out of the import and replaced ${note.count === 1 ? 'it' : 'them'} with variable references.`;
    case 'shell-expansion':
      return `Kept ${plural(note.count, 'shell expression', 'shell expressions')} as plain text without running ${note.count === 1 ? 'it' : 'them'}.`;
    case 'file-path-cleared':
      return `Cleared ${plural(note.count, 'file path', 'file paths')} for safety; choose ${note.count === 1 ? 'the file' : 'the files'} again before sending.`;
    case 'connection-option':
      return `Skipped connection option ${note.name}; configure connection settings on the environment instead.`;
    case 'unknown-option':
      return `Skipped unrecognized option ${note.name}.`;
    case 'invalid-option-value':
      return `Ignored invalid value for option ${note.name}.`;
    case 'unsupported-auth':
      return note.count && note.count > 1
        ? `Kept ${note.count} unsupported "${note.name}" sign-in entries as-is.`
        : `Kept unsupported "${note.name}" sign-in as-is.`;
    case 'unsupported-body':
      return note.count && note.count > 1
        ? `Kept ${note.count} unsupported "${note.name}" bodies as-is.`
        : `Kept unsupported "${note.name}" body as-is.`;
    case 'scripts-kept':
      return `Kept ${plural(note.count, 'script', 'scripts')} as text without running ${note.count === 1 ? 'it' : 'them'}.`;
    case 'examples-left-out':
      return `Left out ${plural(note.count, 'saved example reply', 'saved example replies')}: ${EXAMPLE_LIMITS}`;
    case 'example-bodies-cut':
      return `Kept only the first 64 KB of the body of ${plural(note.count, 'saved example reply', 'saved example replies')}.`;
    case 'example-bodies-left-out':
      return `Left out the body of ${plural(note.count, 'saved example reply', 'saved example replies')} that ${note.count === 1 ? 'is' : 'are'} too large, or hold${note.count === 1 ? 's' : ''} a credential that cannot be masked for certain.`;
    case 'graphql-converted':
      return `Converted ${plural(note.count, 'GraphQL body', 'GraphQL bodies')} to JSON.`;
    case 'disabled-secrets-skipped':
      return `Skipped ${plural(note.count, 'disabled secret', 'disabled secrets')}.`;
    case 'credentials-in-body':
      return `Left ${plural(note.count, 'credential', 'credentials')} in a request body that could not be edited safely; replace ${note.count === 1 ? 'it' : 'them'} with variable references before sharing.`;
    case 'secret-renamed':
      return `Renamed duplicate secret "${note.from}" to "${note.to}" because its value differed.`;
    case 'only-first-command':
      return 'Imported only the first command and ignored everything after the command separator.';
    case 'data-dropped':
      return `Dropped ${plural(note.count, 'extra data option', 'extra data options')} that could not be combined with a file or multipart body.`;
    case 'remote-reference':
      return `Skipped ${plural(note.count, 'remote or file reference', 'remote or file references')}; only local "#/" references are resolved.`;
    case 'relative-server-url':
      return `Skipped ${plural(note.count, 'relative server URL', 'relative server URLs')} because an environment base URL must include a scheme and host.`;
    case 'server-override':
      return `Used the full server URL on ${plural(note.count, 'request', 'requests')} whose server differs from the top-level servers.`;
    case 'cookie-parameter':
      return `Skipped ${plural(note.count, 'cookie parameter', 'cookie parameters')}; cookies are managed per environment.`;
    case 'unsupported-security-scheme':
      return note.count && note.count > 1
        ? `Skipped ${note.count} uses of unsupported "${note.name}" sign-in scheme.`
        : `Skipped unsupported "${note.name}" sign-in scheme.`;
    case 'servers-skipped':
      return `Skipped ${plural(note.count, 'server', 'servers')}: Darang takes 50 at most, each with an address of up to 8,192 characters.`;
    case 'parameters-skipped':
      return `Skipped ${plural(note.count, 'parameter', 'parameters')} of requests that have too many.`;
    case 'bodies-left-empty':
      return `Left ${plural(note.count, 'request body', 'request bodies')} empty after reaching the document body size limit.`;
    case 'security-scheme-dropped':
      return note.count && note.count > 1
        ? `Dropped ${note.count} uses of combined sign-in scheme "${note.name}" that could not be represented alongside another scheme.`
        : `Dropped combined sign-in scheme "${note.name}" that could not be represented alongside another scheme.`;
    default:
      return note satisfies never;
  }
}

/** Turns a structured export note into a plain-language sentence for the user. */
export function exportNoteText(note: ExportNote): string {
  switch (note.kind) {
    case 'oauth2-omitted':
      return 'Omitted OAuth 2.0 sign-in because a cURL command cannot perform an OAuth 2.0 flow.';
    case 'signed-sign-in-omitted':
      return 'Left out the sign-in: Darang signs each request anew, which this command or code does not do.';
    case 'unsupported-auth-omitted':
      return 'Omitted unsupported sign-in settings from the exported command.';
    case 'unsupported-body-omitted':
      return 'Omitted an unsupported request body from the exported command.';
    case 'unsupported-parts-omitted':
      return `Omitted ${plural(note.count, 'unsupported part', 'unsupported parts')} of the request body from the exported command.`;
    case 'basic-username-colon':
      return 'Omitted Basic authentication because cURL cannot represent a username containing a colon.';
    case 'multipart-part-name-equals':
      return `Multipart part "${note.name}" contains "=" and cannot be represented faithfully in cURL.`;
    case 'content-type-dropped':
      return `Dropped content type for "${note.name}" because it cannot be represented safely in cURL.`;
    case 'header-dropped':
      return `Dropped header "${note.name}" because its name is not a valid HTTP header token.`;
    case 'restricted-header-omitted':
      return `Omitted header "${note.name}" because that program's HTTP library refuses to set it.`;
    case 'unsupported-items-skipped':
      return `Skipped ${plural(note.count, 'unsupported item', 'unsupported items')} during export.`;
    case 'own-values':
      return `The request has its own values for ${note.names.map(name => `{{${name}}}`).join(', ')}, which are not in what was written.`;
    case 'own-environments-omitted':
      return `Left out the environment or the values that ${plural(note.count, 'folder or request has', 'folders and requests have')} of their own: other programs do not know them.`;
    case 'folders-flattened':
      return `Flattened ${plural(note.count, 'deeply nested folder', 'deeply nested folders')} at the maximum nesting depth.`;
    case 'checks-omitted':
      return `Left out the checks, captured values and scripts of ${plural(note.count, 'request', 'requests')}, which this format has no place for.`;
    case 'sockets-omitted':
      return `Left out ${plural(note.count, 'WebSocket request', 'WebSocket requests')}, which this format has no place for.`;
    case 'scripts-not-run':
      return 'The request has scripts, which this code does not run: what they set or change is not in it.';
    case 'secrets-to-other-origin':
      return `Check the address before you run it: ${note.origin} is not an address of this environment, and the command sends ${note.names.join(', ')} there.`;
    default:
      return note satisfies never;
  }
}
