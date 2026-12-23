import { defineMainExtension } from '@host/main/define';
import { manifest } from '../manifest';
import { universeShared } from '../shared';

export const universeMain = defineMainExtension({
  kind: 'feature',
  manifest,
  shared: universeShared
});
