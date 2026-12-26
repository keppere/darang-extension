import { createElement } from 'react';
import { Download } from 'lucide-react';
import type { ConnectionKindDef } from '@host/renderer/connectionKinds';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { draftFromEnvironment } from './environmentDraft';
import { openImport } from '../transfer/import.store';
import { HTTP_ENVIRONMENT_KIND } from './environmentKind';

/** HTTP environments in the connection dialog. */
export const environmentConnectionKind: ConnectionKindDef<'http'> = {
  kind: HTTP_ENVIRONMENT_KIND,
  loadSaved: id => {
    const environment = findEnvironment(useEnvironmentsStore.getState().environments, id);
    return environment && !environment.problem ? draftFromEnvironment(environment) : undefined;
  },
  pickerExtras: [
    {
      id: 'http-import',
      icon: size => createElement(Download, { size }),
      label: 'Import requests',
      blurb: 'Collection, environment or cURL',
      run: () => openImport()
    }
  ]
};
