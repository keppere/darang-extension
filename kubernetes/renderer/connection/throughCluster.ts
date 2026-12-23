import type { TunnelMatch } from '@host/renderer/query';

/** The connections whose tunnel goes into `clusterId`, with the `namespace/name` each one reaches. */
export const throughCluster =
  (clusterId: string): TunnelMatch =>
  config => {
    const tunnel = config.kubeTunnel;
    return tunnel?.clusterId === clusterId
      ? { tunnelTarget: `${tunnel.namespace}/${tunnel.name}` }
      : undefined;
  };
