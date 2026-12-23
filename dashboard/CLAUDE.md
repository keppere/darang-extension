# extensions/dashboard/ — the dashboard extension

The saved JSON schema, serializer, validator, and AI protocol live in `extensions/dashboard/shared/` (process-neutral; main and renderer register them via `ctx.shared.register(dashboardShared)`).

- **Manual save only (`autosaves: false`, `supportsManualSave: true`).** Edits stay in `dashboard.store` until the user saves via `Ctrl+S`, tab context menu Save / Discard Changes, or Save As. Dirty tracking uses `docUi.isDirty` / `subscribeDirty` and never writes `saveError` or overloads `saveFailed`.
- **Host boundary:** Dashboard components, hooks, and stores never reach the host's bridges or stores. Use `@host/renderer/query`, `@host/renderer/cloudDocuments`, `@host/renderer/files`, `@host/renderer/uiState`, and `@host/renderer/themeColors`.
- **Lazy heavy bundles:** Keep `DashboardEditor`, `VisualizePreviewModal`, and `echarts` behind `React.lazy` / dynamic `import()` so initial renderer startup stays lean.
- **Read-only widget SQL:** Widget execution and drawer previews run SQL through `assessWidgetSql` / `assessEsqlReadOnly` before calling `executeWidgetQuery`.
