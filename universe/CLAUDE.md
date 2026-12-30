# extensions/universe/ — Universe tab extension

Renderer-only extension providing the interactive 3D gravity simulation tab and its launcher entry.

- **Tab kind:** `universe` (`singleton: true`, `pinned: true`), registered via `tabKinds`.
- **Persistence:** Never saved to `tab_sessions`, `workspace_tabs`, workspace snapshots, or `CloudSession`.
- **Launcher:** Registered via `launcherApps` in `activate`, opening the tab through `ctx.tabs.open('universe', {})`.
- **Imports:** Only `@host/*` (UI primitives from `@host/renderer/ui`), `@shared/utils/*` and `@ext/universe/*`.
- **Trails:** the old frame fades instead of being wiped, so whatever makes it wrong (another scene, camera move, draw distance,
  theme, size, a removed body) sets `stale` in `runner.ts`: the next frame is wiped and drawn at full strength. The canvas has
  `float16` pixels because 8-bit ones stop fading at alpha 4 and leave a smudge.
- **Edits work while paused**, when no step runs: `bodies.ts` changes take effect at once, never "at the next step".
- **Names:** a body whose type changes loses its name and everything it had as the real one (`loseName`). Names that would overlap
  are left out, the bigger body's stays (`layout.ts`).
- **Panels do not overlap:** the hint and the selected body's card share one row (`[data-universe-footer]`), hidden while a menu is
  open; the tooltip avoids both (`placeTooltip`) and is not shown for the selected body. Menus stay inside the pane.
- **Inflow:** on in the random sky, off in the solar scenes, until the user sets it by hand.
- **Keys** (`keyboard.ts`) work while the pane itself has the focus; a new one is named in the hint and the controls.
- **Measuring memory:** Playwright's `waitForSelector` returns a handle that keeps the closed pane alive; dispose it, or every
  open and close looks like a leak.
