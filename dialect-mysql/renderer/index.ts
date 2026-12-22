import { defineRendererExtension } from '@host/renderer/define';
import { mysqlCore } from '@ext/dialect-mysql/shared';
import { mysqlConnectionUi } from './connection';
import { mysqlEditorUi } from './editor';
import { mysqlIcon } from './icon';
import { mysqlResultsUi } from './results';
import { MySQLProvider } from './telemetry';
import { mysqlUi } from './ui';

/** The dialect's renderer entry: the host registers its core and these halves. */
export const mysqlRenderer = defineRendererExtension({
  kind: 'dialect',
  core: mysqlCore,
  ui: mysqlUi,
  editor: mysqlEditorUi,
  results: mysqlResultsUi,
  connection: mysqlConnectionUi,
  icon: mysqlIcon,
  telemetry: new MySQLProvider()
});

export const mysqlRendererPack = mysqlRenderer.pack;
