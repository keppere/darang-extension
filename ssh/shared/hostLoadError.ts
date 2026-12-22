/** Why a saved SSH host could not be loaded for headless use. */
export class SshHostLoadError extends Error {
  constructor(
    /** `locked`: the master key is not unlocked or cannot open the row. `not-found`: no such host. */
    readonly kind: 'locked' | 'not-found',
    message: string
  ) {
    super(message);
    this.name = 'SshHostLoadError';
  }
}
