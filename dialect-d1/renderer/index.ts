import { defineRendererExtension } from '@host/renderer/define';
import { d1Core } from '@ext/dialect-d1/shared';
import { d1ConnectionUi } from './connection';
import { d1EditorUi } from './editor';
import { d1Icon } from './icon';
import { d1ResultsUi } from './results';
import { createD1Telemetry } from './telemetry';
import { d1Ui } from './ui';

/** The dialect's renderer entry: the host registers its core and these halves. */
export const d1Renderer = defineRendererExtension({
  kind: 'dialect',
  core: d1Core,
  ui: d1Ui,
  editor: d1EditorUi,
  results: d1ResultsUi,
  connection: d1ConnectionUi,
  icon: d1Icon,
  telemetry: createD1Telemetry()
});

export const d1RendererPack = d1Renderer.pack;
