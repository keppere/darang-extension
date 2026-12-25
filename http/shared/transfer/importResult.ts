import type {
  HttpCollection,
  HttpRequestTemplate,
  HttpVariable
} from '@ext/http/shared/collection.types';
import type { SecretValue } from '@ext/http/shared/environment';

export interface ImportedEnvironment {
  name: string;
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
  | { kind: 'unsupported-auth'; name: string; count?: number }
  | { kind: 'unsupported-body'; name: string; count?: number }
  | { kind: 'scripts-kept'; count: number }
  | { kind: 'examples-omitted'; count: number }
  | { kind: 'graphql-converted'; count: number }
  | { kind: 'disabled-secrets-skipped'; count: number };

export type CollectionImportResult =
  | { ok: true; collection: HttpCollection; secrets: SecretValue[]; notes: ImportNote[] }
  | { ok: false; message: string };

export type RequestImportResult =
  | { ok: true; request: HttpRequestTemplate; secrets: SecretValue[]; notes: ImportNote[] }
  | { ok: false; message: string };

export type EnvironmentImportResult =
  | { ok: true; environment: ImportedEnvironment; secrets: SecretValue[]; notes: ImportNote[] }
  | { ok: false; message: string };

export type ImportResult = CollectionImportResult | RequestImportResult | EnvironmentImportResult;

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
    case 'examples-omitted':
      return `Omitted ${plural(note.count, 'saved example reply', 'saved example replies')}.`;
    case 'graphql-converted':
      return `Converted ${plural(note.count, 'GraphQL body', 'GraphQL bodies')} to JSON.`;
    case 'disabled-secrets-skipped':
      return `Skipped ${plural(note.count, 'disabled secret', 'disabled secrets')}.`;
    default:
      return note satisfies never;
  }
}
