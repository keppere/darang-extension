# extensions/http/ — the HTTP client

A connection kind, `http`: an environment (base URL, variables, secrets). The rules for collections and requests are in `shared/`; the
engine that sends them and the collection document come next.

## Layout

- `shared/` holds the rules, with no I/O: the collection format and its repair, variables, URLs, headers, redirects, cookies, secret
  marking, `environmentRules.ts` (what may be saved) and `ipc.ts` (the `http:` channels).
- `main/environmentStore.ts` reads and writes environments as sealed rows of the host's `connections` table.
- `renderer/connection/` is the connection dialog's kind, `renderer/home/` and `renderer/sidebar/` its card and section.

## Rules

- **A secret's value never leaves main.** `HttpEnvironmentSummary` is what the window gets: names only. `summaryOf` names each field
  it passes on, never a spread of what is sealed. The window changes secrets by id (`HttpEnvironmentChange`): one it does not mention
  is kept, so a stale form cannot drop a secret that just synced.
- A save merges into what is stored, so settings this version does not know are written back. An environment that cannot be read is
  listed with a `problem` and never saved over.
- An environment whose filled-in base URL names this machine is local-only (`isLocalOnlyEnvironment`).
- Text made from a secret is a `MarkedText`. Join, encode and mask it with `markedText.ts`; never take `.text` into something shown,
  logged or stored.
- No other API client's product name in code, UI text, tests or fixtures.
