import type { ProjectLink } from '@ext/http/shared/environmentSummary';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';

/** What an import would bring in, as the window shows it: names, numbers and sentences, never a secret's value. */
export interface ImportPreview {
  importId: string;
  kind: 'collection' | 'request' | 'environment';
  name: string;
  folderCount: number;
  requestCount: number;
  variableCount: number;
  /** A secret without a value is one the file only asks for. */
  secrets: { name: string; hasValue: boolean }[];
  /** The servers a collection names, for a new environment to start from. */
  environments: { name: string; baseUrl: string }[];
  notes: string[];
}

/** Where an import's secrets go. */
export type SecretsTarget =
  | {
      kind: 'new-environment';
      name: string;
      projects?: ProjectLink[];
      /** Which of the file's servers it starts from. */
      serverIndex?: number;
    }
  | { kind: 'environment'; environmentId: string };

export interface StoreSecretsRequest {
  importId: string;
  target: SecretsTarget;
  /** False for an environment that is imported without its secrets. */
  includesSecrets: boolean;
  /** What the user typed for secrets that came without a value, by name. */
  typedValues: Record<string, string>;
  /** Names in use where the import goes: a secret would come before them. */
  reservedNames: string[];
}

/** What is in the environment now. */
export interface StoredSecrets {
  environmentId: string;
  secretCount: number;
  /** The name each secret had in the import, and the one it was given. */
  names: [wished: string, given: string][];
}

/** The import itself, its references fitted to the names the secrets were given. */
export type ImportedContent =
  { kind: 'collection'; content: string } | { kind: 'request'; request: HttpRequestTemplate };

export interface ExportCheck {
  notes: string[];
  /** Where a credential is written out instead of referred to, by the name of the folder or request. */
  literalSecrets: string[];
  literalSecretCount: number;
}
