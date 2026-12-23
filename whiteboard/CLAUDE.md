# extensions/whiteboard/ — the whiteboard extension

The saved format, parser, equivalence and size limits live in `extensions/whiteboard/shared/` (process-neutral; main and renderer register them via `ctx.shared.register(whiteboardShared)`).

- **A new element type, tool or action is one module plus one registration** (`renderer/elements/index.ts`,
  `renderer/tools/index.ts`, `renderer/actions/index.ts`). Callers read `capabilities`; never `switch` on a type or id.
- `renderer/core/`, `renderer/elements/` and `renderer/tools/` import no React, stores, bridges or DOM; text measurement is
  the injected `MeasureEnv`. Editor engine modules never import `whiteboard.store` or host stores: the tab host owns the
  session, loading and saving through `@host/renderer/*`.
- No module-level mutable state in the editor: several boards must be able to mount at once.
- `x, y, width, height` is the **unrotated** box for every element. `ElementDefinition.bounds()` returns the
  rotated box, so don't feed it into local-space maths.
- `resize()` receives raw, signed handle bounds and applies flips, aspect lock and centring itself.
- Elements store colour ids, never colour values; the painter resolves them from `--color-wb-*` tokens
  (`src/styles/tokens.css`, tested in `renderer/whiteboardTokens.host.test.ts`).
- Version 1 supports rotation via `angle` on box elements (lines and arrows keep `angle: 0` with rotated points).
- A line or arrow's `points` are control points. Draw, hit-test, bound and place labels from
  `getRenderedLinearPoints` (`renderer/elements/shared/linearPath.ts`), never from `points`.
- A resize of a rotated element goes through `pinResizedElementToFixedPoint` after `def.resize()`.
- Saves and sync reconciliation for one board share a per-tab queue (`renderer/whiteboardAutosave.ts`).
  Claim the queue synchronously after the last check, or two waiters run at once.
