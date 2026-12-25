import { NewCollectionHost } from './collections/NewCollectionHost';
import { ForgetSchemasOnRefresh } from './schema/ForgetSchemasOnRefresh';
import { TransferDialogs } from './transfer/TransferDialogs';

/** What the pack keeps in the window. The host takes one app effect from each extension. */
export function MongoAppEffects() {
  return (
    <>
      <NewCollectionHost />
      <ForgetSchemasOnRefresh />
      <TransferDialogs />
    </>
  );
}
