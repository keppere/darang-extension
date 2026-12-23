import { defineRendererExtension } from '@host/renderer/define';
import { postgresqlCore } from '@ext/dialect-postgresql/shared';
import { postgresqlConnectionUi } from './connection';
import { postgresqlEditorUi } from './editor';
import { postgresqlIcon } from './icon';
import { postgresqlResultsUi } from './results';
import { PostgreSQLProvider } from './telemetry';
import { postgresqlUi } from './ui';

/** The dialect's renderer entry: the host registers its core and these halves. */
export const postgresqlRenderer = defineRendererExtension({
  kind: 'dialect',
  core: postgresqlCore,
  ui: postgresqlUi,
  editor: postgresqlEditorUi,
  results: postgresqlResultsUi,
  connection: postgresqlConnectionUi,
  icon: postgresqlIcon,
  telemetry: new PostgreSQLProvider()
});

export const postgresqlRendererPack = postgresqlRenderer.pack;
