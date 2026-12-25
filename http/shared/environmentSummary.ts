import type { DbEnvironment } from '@shared/types/connection.types';
import type { HttpAuth, HttpVariable } from './collection.types';
import type { HttpSecret, SecretValue } from './environment';
import type { HttpNetworkForm } from './networkForm';

export const HTTP_CONNECTION_KIND = 'http';

export interface ProjectLink {
  id: string;
  name: string;
}

/** A secret as the window knows it. Its value stays in main. */
export type HttpSecretName = Pick<HttpSecret, 'id' | 'name'>;

/** A saved environment as the window sees it: everything it may show, and no secret value. */
export interface HttpEnvironmentSummary {
  id: string;
  name: string;
  projects: ProjectLink[];
  /** The tag every connection has. Untagged counts as development. */
  environment?: DbEnvironment;
  color?: string;
  baseUrl: string;
  variables: HttpVariable[];
  secrets: HttpSecretName[];
  allowedOrigins: string[];
  /** Its credential is a reference. Of one this version does not know, only that there is one. */
  auth?: HttpAuth;
  asksBeforeChanges: boolean;
  network: HttpNetworkForm;
  /** Its certificate files nobody picked on this device. It sends nothing until they are. */
  unpickedFiles: string[];
  /** Why it cannot be used or saved: the master key does not open it, or this version cannot read what it holds. */
  problem?: 'locked' | 'unreadable';
}

/** A new secret, or a change to a saved one. Without `value`, a saved secret keeps the one it has. */
export interface HttpSecretChange extends HttpSecretName {
  value?: string;
}

/** Secrets for a saved environment, from a request's editor or an import. */
export interface NewSecrets {
  environmentId: string;
  /** Under the names they would like. */
  secrets: SecretValue[];
  /** Names in use elsewhere: a secret goes before a collection's variable of the same name. */
  reservedNames: string[];
}

/**
 * What the connection dialog saves. Secrets are changed one by one, so one that arrived from another device while the
 * dialog was open is not lost.
 */
export interface HttpEnvironmentChange {
  /** Absent for a new environment. */
  id?: string;
  name: string;
  environment: DbEnvironment;
  color?: string;
  /** Only for a new environment; `http:env-set-projects` changes them later. */
  projects?: ProjectLink[];
  baseUrl: string;
  variables: HttpVariable[];
  allowedOrigins: string[];
  secrets: HttpSecretChange[];
  removedSecretIds: string[];
  /** Left out, or of a kind this version does not know, the saved one stays. */
  auth?: HttpAuth;
  asksBeforeChanges: boolean;
  network: HttpNetworkForm;
}
