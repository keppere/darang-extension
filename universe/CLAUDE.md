# extensions/universe/ — Universe tab extension

Renderer-only extension providing the interactive 3D gravity simulation tab and its launcher entry.

- **Tab kind:** `universe` (`singleton: true`, `pinned: true`), registered via `tabKinds`.
- **Persistence:** Never saved to `tab_sessions`, `workspace_tabs`, workspace snapshots, or `CloudSession`.
- **Launcher:** Registered via `launcherApps` in `activate`, opening the tab through `ctx.tabs.open('universe', {})`.
- **Imports:** Only `@host/*` (UI primitives from `@host/renderer/ui`), `@shared/utils/*` and `@ext/universe/*`.
