import { defineRendererExtension } from '@host/renderer/define';
import { duckdbCore } from '@ext/dialect-duckdb/shared';
import { duckdbConnectionUi } from './connection';
import { duckdbEditorUi } from './editor';
import { duckdbIcon } from './icon';
import { duckdbResultsUi } from './results';
import { DuckDBProvider } from './telemetry';
import { duckdbUi } from './ui';

/** The dialect's renderer entry: the host registers its core and these halves. */
export const duckdbRenderer = defineRendererExtension({
  kind: 'dialect',
  core: duckdbCore,
  ui: duckdbUi,
  editor: duckdbEditorUi,
  results: duckdbResultsUi,
  connection: duckdbConnectionUi,
  icon: duckdbIcon,
  telemetry: new DuckDBProvider()
});

export const duckdbRendererPack = duckdbRenderer.pack;
