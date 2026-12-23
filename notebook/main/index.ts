import { defineMainExtension } from '@host/main/define';
import { manifest } from '../manifest';
import { notebookShared } from '../shared';

export const notebookMain = defineMainExtension({
  kind: 'feature',
  manifest,
  shared: notebookShared
});
