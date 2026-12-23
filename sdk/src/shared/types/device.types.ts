// ──────────────────────────────────────────────
// device.types.ts: the devices an account is signed in on
// ──────────────────────────────────────────────

export interface DeviceInfo {
  /** The server's id for the device, used to rename or remove it. */
  id: string;
  name: string;
  platform: string | null;
  arch: string | null;
  appVersion: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  /** This install. */
  current: boolean;
}

/** `available: false` for a server that predates devices, or when nobody is signed in. */
export type DeviceList = { available: true; devices: DeviceInfo[] } | { available: false };
