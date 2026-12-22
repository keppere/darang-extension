interface Window {
  /** The terminal tab in front (an extension kind's shell), for the e2e specs. */
  e2eTerminal?: {
    text: () => string;
    status: () => string;
  };
}
