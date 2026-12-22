import { defineWorkerExtension } from '@host/worker/define';
import { d1Core } from '@ext/dialect-d1/shared';
import { D1Adapter } from './D1Adapter';

/** The DB worker registers `core` before it creates an adapter (its SQL rules run here too). */
export const { core, createAdapter } = defineWorkerExtension({
  kind: 'dialect',
  core: d1Core,
  createAdapter: () => new D1Adapter()
});
