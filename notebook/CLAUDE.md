# extensions/notebook/

Self-contained Markdown notebook extension.

## Layout

- `manifest.ts` — extension manifest (`id: 'notebook'`).
- `shared/` — process-neutral types (`notebookTypes.ts`), v2 seed/serialization/hash helpers (`notebookDocument.ts`), sync equivalence & conflict policy (`notebookEquivalence.ts`, `notebookSync.ts`), and AI action schema / prompt tool (`ai.ts`). Imports neither Node, Electron, React, nor `@host/{main,renderer}/*`.
- `renderer/` — TipTap/ProseMirror editor components, `notebook.store.ts`, autosave/initializer/page/serialization utilities, `.dnb` file helpers, and AI action handlers, registered in `renderer/index.ts`. Communicates with app state only through `@host/renderer/*` (`ui` and `icons` included) and `@shared/*`.
