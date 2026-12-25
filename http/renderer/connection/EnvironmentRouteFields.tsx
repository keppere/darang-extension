import { Note, Row } from '@host/renderer/connectionDialog';
import { useTunnelHosts, type TunnelHost } from '@host/renderer/query';
import { Input, SegmentedControl, Select } from '@host/renderer/ui';
import type { RouteDraft } from './networkDraft';

const DIRECT = 'direct';

const optionLabel = ({ name, kindLabel, problem }: TunnelHost): string => {
  switch (problem) {
    case undefined:
      return `${name} (${kindLabel})`;
    case 'locked':
      return `${name} (${kindLabel}, locked)`;
    case 'not-installed':
      return `${name} (${kindLabel} is not installed)`;
    default:
      return problem satisfies never;
  }
};

/** Why nothing can be sent through the chosen host or cluster now. */
function unavailableText(chosen: TunnelHost | undefined): string | undefined {
  if (!chosen) {
    return 'The host or cluster this environment goes through is not saved on this device.';
  }
  switch (chosen.problem) {
    case undefined:
      return undefined;
    case 'locked':
      return `Your master secret key does not open ${chosen.name}. Unlock it in Settings.`;
    case 'not-installed':
      return `${chosen.name} needs ${chosen.kindLabel}, which is not installed.`;
    default:
      return chosen.problem satisfies never;
  }
}

interface EnvironmentRouteFieldsProps {
  route: RouteDraft;
  errors: Partial<Record<string, string>>;
  onChange: (change: Partial<RouteDraft>) => void;
}

/** The saved host or cluster the requests go through, and where in a cluster they end. */
export function EnvironmentRouteFields({ route, errors, onChange }: EnvironmentRouteFieldsProps) {
  const isRouted = route.through !== undefined;
  const hosts = useTunnelHosts(isRouted ? route.itemId : undefined);
  const chosen = hosts.find(
    ({ id, configKey }) => id === route.itemId && configKey === route.through
  );
  const unavailable = isRouted ? unavailableText(chosen) : undefined;
  const choose = (id: string): void => {
    const host = hosts.find(candidate => candidate.id === id);
    onChange({ through: host?.configKey, itemId: host?.id ?? '' });
  };
  return (
    <>
      <Select
        label="Reach the server"
        value={isRouted ? route.itemId : DIRECT}
        onChange={e => choose(e.target.value)}
        error={errors.route}
        options={[
          { value: DIRECT, label: 'Directly' },
          ...hosts.map(host => ({
            value: host.id,
            label: optionLabel(host),
            disabled: host.problem !== undefined
          })),
          ...(isRouted && !chosen
            ? [{ value: route.itemId, label: 'Not saved on this device', disabled: true }]
            : [])
        ]}
      />
      {unavailable && (
        <Note tone="warning">
          {unavailable} Until then, requests of this environment fail. They are never sent directly.
        </Note>
      )}
      {route.through === 'sshTunnel' && (
        <span className="field__hint">
          The base URL is looked up on the host, so localhost there is the host itself.
        </span>
      )}
      {route.through === 'kubeTunnel' && (
        <>
          <SegmentedControl<RouteDraft['targetKind']>
            label="End at"
            value={route.targetKind}
            onChange={targetKind => onChange({ targetKind })}
            options={[
              { value: 'service', label: 'A Service' },
              { value: 'pod', label: 'One pod' }
            ]}
          />
          <Row>
            <div className="flex-1">
              <Input
                label="Namespace"
                value={route.namespace}
                onChange={e => onChange({ namespace: e.target.value })}
                error={errors.routeNamespace}
                className="font-mono text-xs"
                spellCheck={false}
              />
            </div>
            <div className="flex-1">
              <Input
                label={route.targetKind === 'service' ? 'Service' : 'Pod'}
                value={route.targetName}
                onChange={e => onChange({ targetName: e.target.value })}
                error={errors.routeName}
                className="font-mono text-xs"
                spellCheck={false}
              />
            </div>
            <div className="w-32">
              <Input
                label="Port"
                value={route.port}
                onChange={e => onChange({ port: e.target.value })}
                placeholder="8080"
                error={errors.routePort}
                className="font-mono text-xs"
                spellCheck={false}
              />
            </div>
          </Row>
          <span className="field__hint">
            Only requests to the base URL can go this way. Its host name can be any the server
            answers to.
          </span>
        </>
      )}
    </>
  );
}
