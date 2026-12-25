const MB = 1024 * 1024;

/** How much of a reply's body is kept. A download has no limit. */
export const DEFAULT_REPLY_BYTES = 200 * MB;
export const MIN_REPLY_BYTES = MB;
export const MAX_REPLY_BYTES = 1024 * MB;
