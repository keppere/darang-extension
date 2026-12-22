import { defineRendererExtension } from '@host/renderer/define';
import { mssqlCore } from '@ext/dialect-mssql/shared';
import { mssqlConnectionUi } from './connection';
import { mssqlEditorUi } from './editor';
import { mssqlIcon } from './icon';
import { mssqlResultsUi } from './results';
import { MssqlProvider } from './telemetry';
import { mssqlUi } from './ui';

/** The dialect's renderer entry: the host registers its core and these halves. */
export const mssqlRenderer = defineRendererExtension({
  kind: 'dialect',
  core: mssqlCore,
  ui: mssqlUi,
  editor: mssqlEditorUi,
  results: mssqlResultsUi,
  connection: mssqlConnectionUi,
  icon: mssqlIcon,
  telemetry: new MssqlProvider()
});

export const mssqlRendererPack = mssqlRenderer.pack;
