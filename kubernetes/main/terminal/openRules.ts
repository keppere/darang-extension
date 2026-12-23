export interface CheckTerminalOpenParams {
  flagOn: boolean;
  readOnly: boolean;
  environment?: string;
  clusterName: string;
  confirm?: string;
  execTrusted: boolean;
}

export const TERMINAL_OFF_MESSAGE =
  'The terminal is off for this cluster on this device. Turn it on first.';

export const TERMINAL_READ_ONLY_MESSAGE =
  "A shell holds the cluster's credentials, so a read-only cluster cannot be held to read-only in one. Use the kubectl tab, which only runs commands that look.";

export const TERMINAL_PRODUCTION_CONFIRM_MESSAGE =
  'This is a production cluster. Type its name to open a terminal.';

export const TERMINAL_EXEC_UNTRUSTED_MESSAGE =
  'This cluster uses a credential plugin you have not approved on this device yet. Open its connection to review it.';

/**
 * Checks whether a local terminal shell may open for the given cluster facts.
 * Returns an explanatory string if refused, or undefined if permitted.
 */
export function checkTerminalOpen({
  flagOn,
  readOnly,
  environment,
  clusterName,
  confirm,
  execTrusted
}: CheckTerminalOpenParams): string | undefined {
  // Facts that cannot change come before the things the person can do about it: a read-only cluster never gets a shell, so
  // it is not told to turn the switch on, and a name is not asked for when the shell would be refused afterwards.
  if (readOnly) {
    return TERMINAL_READ_ONLY_MESSAGE;
  }
  if (!flagOn) {
    return TERMINAL_OFF_MESSAGE;
  }
  if (!execTrusted) {
    return TERMINAL_EXEC_UNTRUSTED_MESSAGE;
  }
  if (environment === 'production' && confirm?.trim() !== clusterName.trim()) {
    return TERMINAL_PRODUCTION_CONFIRM_MESSAGE;
  }
  return undefined;
}
