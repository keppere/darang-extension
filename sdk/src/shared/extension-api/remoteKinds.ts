/** How the assistant names a remote kind (a host) in tool descriptions, sources and errors. */
export interface RemoteKindWords {
  /** In full: "Remote host". */
  label: string;
  /** In short: "host". */
  noun: string;
  /** What the user must do before the assistant can use one that needs them. */
  userStep: string;
  /** The prefix of the kind's tab kinds (`<prefix>-terminal`), which maps a tab in the UI snapshot back to the kind. */
  tabKindPrefix: string;
}
