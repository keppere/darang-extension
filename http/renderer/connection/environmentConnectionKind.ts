import type { ConnectionKindDef } from '@host/renderer/connectionKinds';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { draftFromEnvironment } from './environmentDraft';
import { HTTP_ENVIRONMENT_KIND } from './environmentKind';

/** HTTP environments in the connection dialog. */
export const environmentConnectionKind: ConnectionKindDef<'http'> = {
  kind: HTTP_ENVIRONMENT_KIND,
  loadSaved: id => {
    const environment = findEnvironment(useEnvironmentsStore.getState().environments, id);
    return environment && !environment.problem ? draftFromEnvironment(environment) : undefined;
  }
};
