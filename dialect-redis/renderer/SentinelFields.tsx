// ──────────────────────────────────────────────
// Connection form fields for Redis modes: Standalone, Sentinel (R10) or Cluster (R9), and the address map.
// ──────────────────────────────────────────────

import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Button, Input, SegmentedControl, Toggle } from '@host/renderer/ui';
import { Note, Row, type DbDraft, type SectionProps } from '@host/renderer/connectionDialog';
import { errorMessage } from '@shared/utils/errors';
import {
  DEFAULT_REDIS_KEY_DELIMITER,
  DEFAULT_REDIS_PORT,
  DEFAULT_SENTINEL_PORT,
  MAX_REDIS_KEY_DELIMITER_LENGTH,
  isRedisReadOnly,
  parseRedisAddressMap,
  parseRedisNodeList,
  redisConfirmDangerous,
  redisConnectionMode,
  redisModePatch,
  type RedisConnectionMode,
  type RedisOptions
} from '@ext/dialect-redis/shared';

type Props = SectionProps<DbDraft>;

const MODES = [
  { value: 'standalone' as const, label: 'Standalone' },
  { value: 'sentinel' as const, label: 'Sentinel' },
  { value: 'cluster' as const, label: 'Cluster' }
];

const MODE_HINTS: Partial<Record<RedisConnectionMode, string>> = {
  sentinel:
    'Host and Port are a Sentinel node. Darang asks it for the master and follows failovers.',
  cluster:
    'Host and Port are one cluster node. Darang discovers the others, routes each key to its master and scans every master. A cluster has db0 only.'
};

/** What a parse of the field's text says is wrong, or undefined. */
function problemWith(parse: () => unknown): string | undefined {
  try {
    parse();
    return undefined;
  } catch (err) {
    return errorMessage(err);
  }
}

/** Drawn after Host and Port: the mode, and in Sentinel mode the master name, more nodes and the Sentinel login. */
export function RedisModeFields({ draft, patch }: Props) {
  const [showPassword, setShowPassword] = useState(false);
  const mode = redisConnectionMode(draft);
  const options = draft.redisOptions ?? {};
  const set = (next: Partial<RedisOptions>) => patch({ redisOptions: { ...options, ...next } });
  const tunnelled = !!draft.sshTunnel?.hostId || !!draft.kubeTunnel?.clusterId;

  return (
    <>
      <SegmentedControl
        label="Mode"
        value={mode}
        onChange={next => patch(redisModePatch(draft, next))}
        options={MODES}
        hint={MODE_HINTS[mode]}
      />
      {mode === 'cluster' && (
        <>
          <Input
            label="More cluster nodes"
            value={options.clusterNodes ?? ''}
            onChange={e => set({ clusterNodes: e.target.value })}
            placeholder="node-2:6379, node-3:6379"
            hint="Tried in turn when the first one does not answer."
            error={problemWith(() => parseRedisNodeList(options.clusterNodes, DEFAULT_REDIS_PORT))}
          />
          {tunnelled && (
            <Note>
              Cluster mode connects to each node directly, so it cannot use a tunnel yet. Remove the
              tunnel, or connect to one node in Standalone mode.
            </Note>
          )}
        </>
      )}
      {mode === 'sentinel' && (
        <>
          <Row>
            <div className="flex-1">
              <Input
                label="Master name"
                value={options.sentinelMasterName ?? ''}
                onChange={e => set({ sentinelMasterName: e.target.value })}
                placeholder="mymaster"
                hint="As in sentinel monitor <name>."
              />
            </div>
            <div className="flex-2">
              <Input
                label="More Sentinel nodes"
                value={options.sentinelNodes ?? ''}
                onChange={e => set({ sentinelNodes: e.target.value })}
                placeholder="sentinel-2:26379, sentinel-3:26379"
                hint="Tried in turn when the first one does not answer."
                error={problemWith(() =>
                  parseRedisNodeList(options.sentinelNodes, DEFAULT_SENTINEL_PORT)
                )}
              />
            </div>
          </Row>
          <Row>
            <div className="flex-1">
              <Input
                label="Sentinel user"
                value={options.sentinelUser ?? ''}
                onChange={e => set({ sentinelUser: e.target.value })}
                placeholder="default (optional)"
              />
            </div>
            <div className="flex-1">
              <Input
                label="Sentinel password"
                type={showPassword ? 'text' : 'password'}
                value={options.sentinelPassword ?? ''}
                onChange={e => set({ sentinelPassword: e.target.value })}
                placeholder="Optional"
                hint="Only when the Sentinel nodes have their own password (requirepass)."
                rightIcon={
                  <Button
                    type="button"
                    variant="icon"
                    size="sm"
                    className="p-0.5"
                    title={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword(v => !v)}
                  >
                    {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                  </Button>
                }
              />
            </div>
          </Row>
          {tunnelled && (
            <Note>
              Sentinel mode connects to each node directly, so it cannot use a tunnel yet. Remove
              the tunnel, or connect to the master in Standalone mode.
            </Note>
          )}
        </>
      )}
    </>
  );
}

/** Advanced section: per-connection safety switches, plus the Sentinel address map in Sentinel mode. */
export function RedisAdvancedFields({ draft, patch }: Props) {
  const options = draft.redisOptions ?? {};
  const set = (next: Partial<RedisOptions>) => patch({ redisOptions: { ...options, ...next } });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <Toggle
          data-testid="redis-readonly-toggle"
          label="Read-only connection"
          checked={isRedisReadOnly(draft)}
          onChange={e => set({ readOnly: e.target.checked })}
        />
        <span className="field__hint">
          Refuses write commands and edit actions in Darang. Pair with a read-only ACL user on the
          server.
        </span>
      </div>
      <div className="flex flex-col gap-1">
        <Toggle
          data-testid="redis-confirm-dangerous-toggle"
          label="Confirm dangerous commands"
          checked={redisConfirmDangerous(draft)}
          onChange={e => set({ confirmDangerous: e.target.checked })}
        />
        <span className="field__hint">
          Asks before running destructive or blocking commands such as FLUSHDB, KEYS, CONFIG SET, or
          EVAL.
        </span>
      </div>
      <div className="flex flex-col gap-1">
        <Input
          data-testid="redis-key-delimiter-input"
          label="Key tree delimiter"
          value={options.keyDelimiter ?? ''}
          onChange={e =>
            set({ keyDelimiter: e.target.value.slice(0, MAX_REDIS_KEY_DELIMITER_LENGTH) })
          }
          placeholder={DEFAULT_REDIS_KEY_DELIMITER}
          maxLength={MAX_REDIS_KEY_DELIMITER_LENGTH}
          className="font-mono"
          hint="Groups keys into folders in the key browser (1–8 characters; defaults to :)."
        />
      </div>
      <RedisAddressMapField draft={draft} patch={patch} />
    </div>
  );
}

/** Advanced section, Sentinel and Cluster modes: where the announced node addresses are reached from here. */
export function RedisAddressMapField({ draft, patch }: Pick<Props, 'draft' | 'patch'>) {
  const mode = redisConnectionMode(draft);
  if (mode === 'standalone') return null;
  const options = draft.redisOptions ?? {};
  return (
    <Input
      label="Address map"
      multiline
      rows={3}
      value={options.addressMap ?? ''}
      onChange={e => patch({ redisOptions: { ...options, addressMap: e.target.value } })}
      placeholder="172.18.0.2:6379=127.0.0.1:16379"
      className="font-mono text-xs"
      spellCheck={false}
      hint={`${mode === 'cluster' ? 'The cluster' : 'Sentinel'} announces addresses inside its own network (Docker, NAT). One announced=reachable pair per line.`}
      error={problemWith(() => parseRedisAddressMap(options.addressMap))}
    />
  );
}

/** The User and Password hints: in Sentinel mode they are the master's and replicas' login. */
export function redisCredentialHints(draft: DbDraft) {
  const mode = redisConnectionMode(draft);
  if (mode === 'cluster') {
    return {
      userPlaceholder: 'default (optional)',
      userHint: 'Every cluster node: leave empty for the default user, or enter an ACL user.'
    };
  }
  return mode === 'sentinel'
    ? {
        userPlaceholder: 'default (optional)',
        userHint: 'The master and replicas: leave empty for the default user, or enter an ACL user.'
      }
    : {
        userPlaceholder: 'default (optional)',
        userHint: 'Leave empty for the default user, or enter an ACL username.'
      };
}
