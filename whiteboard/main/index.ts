import { defineMainExtension } from '@host/main/define';
import { manifest } from '../manifest';
import { whiteboardShared } from '../shared';

export const whiteboardMain = defineMainExtension({
  kind: 'feature',
  manifest,
  shared: whiteboardShared
});
