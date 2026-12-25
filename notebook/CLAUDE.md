# extensions/notebook/

Self-contained Markdown notebook extension.

## Layout

- `manifest.ts` — extension manifest (`id: 'notebook'`).
- `shared/` — process-neutral types (`notebookTypes.ts`), v2 seed/serialization/hash helpers (`notebookDocument.ts`), sync equivalence & conflict policy (`notebookEquivalence.ts`, `notebookSync.ts`), and AI action schema / prompt tool (`ai.ts`). Imports neither Node, Electron, React, nor `@host/{main,renderer}/*`.
- `renderer/` — TipTap/ProseMirror editor components, `notebook.store.ts`, autosave/initializer/page/serialization utilities, `.dnb` file helpers, and AI action handlers, registered in `renderer/index.ts`. Communicates with app state only through `@host/renderer/*` (`ui` and `icons` included) and `@shared/*`.

## Blocks of other extensions

- `renderer/extensionBlocks.ts` is the one place that knows how such a block is stored: a `codeBlock` with the language `darang-block:<kind>` and its config as JSON text, which every older app keeps. The editor shows it as an `extensionBlock` node. Everything that puts a stored document into the editor goes through `toEditorDoc`, and everything that takes one out through `toStoredDoc`.
- A block whose text is not a JSON object stays an ordinary code block, so nothing of it is lost.
- Nothing runs a block but the user. There is no "Run all".
