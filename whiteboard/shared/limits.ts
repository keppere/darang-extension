/** Maximum UTF-8 payload size before the editor warns the user about approaching the sync cap. */
export const WHITEBOARD_WARN_BYTES = 1_000_000;

/**
 * Maximum UTF-8 content size pushed through cloud sync (darang-server / Cloudflare D1 enforces a
 * 2 MB row ceiling; leaving headroom for document metadata and JSON envelope).
 */
export const WHITEBOARD_MAX_PUSH_BYTES = 1_800_000;
