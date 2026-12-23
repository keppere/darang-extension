import { defineMainExtension } from '@host/main/define';
import { manifest } from '../manifest';
import { dashboardShared } from '../shared';

export const dashboardMain = defineMainExtension({
  kind: 'feature',
  manifest,
  shared: dashboardShared
});
