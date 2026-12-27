import type { TabViewProps } from '@host/renderer/tabKinds';
import { RedisKeyDetail } from './detail/RedisKeyDetail';
import { RedisConnectGate } from './RedisConnectGate';

/** `redis-key` tab view: one key's detail in a tab of its own. */
export function RedisKeyTab({ tabId, payload }: TabViewProps<'redis-key'>) {
  const { connectionId, database, key, readOnly } = payload;
  return (
    <RedisConnectGate connectionId={connectionId} purpose="see this key">
      <RedisKeyDetail
        key={key.bytes}
        tabId={tabId}
        target={{ connectionId, database, key }}
        isReadOnly={readOnly === true}
      />
    </RedisConnectGate>
  );
}
