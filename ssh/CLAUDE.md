# extensions/ssh/ — SSH hosts (terminal, SFTP, monitor, tunnels)

**Packaged**: `npm run ext:build` signs it into `out-ext/` (ssh2 bundled as pure
JS, platform `any`), and the app loads it at boot like the dialects. No host list names it; its source reaches tests and the dev
server through `extension-registry/rendererPackaged.ts`.

## Layout

- `main/` holds every Node-side file, whatever process runs it: the IPC handlers and `SshSessionManager` (main process, forks
  through `ctx.workers`, handed over by `useWorkers` in `activate`),
  the `ssh-worker` utility process (`ssh.worker.ts`, its entry in `manifest.ts` `workers`, bundled against the worker host table), its sessions (`SshHostConnection`,
  `ShellSession`, `sftp/`, `monitor/`, `agent/`), and `dbTunnel.ts`, which the database worker opens. They share helpers, and an
  extension's `main/` and `worker/` may not import each other, so there is no `worker/` half.
- `shared/` holds the process-neutral helpers and `ipc.ts`, the `ssh:` channels merged into the core contract.
- `main/index.ts` registers the handlers through `ctx.ipc` (only `ssh:` channels) and closes every session when core asks
  (`ctx.sessions.onCloseAll`: master key reset or deleted, workspace switched).
- Database tunnels: `sshTunnelProvider` (`handlers.ts`, registered with `ctx.tunnels.register`) resolves the host chain and
  trusted keys in main; the DB worker opens the tunnel with `dbTunnelOpener.ts` (`openWorkerTunnel`), listed under `ssh` in the
  manifest's `dbTunnelOpeners`: main sends the package's verified `db-tunnels/ssh.mjs` with the connect request. `isSshTunnelError` is what files a failure under the connection test's tunnel step.
- Local tables: `ssh_known_hosts` and `ssh_revoked_keys` are `shared/localTables.ts` (the manifest's `localTables`), per device (never synced, not scoped by
  `userId`, kept on a master-key reset).
- `renderer/` holds the hosts store, the bridge, the three tab kinds (`ssh-terminal`, `ssh-monitor`, `ssh-sftp`, payloads in
  `sshTabs.ts`), their views, the host menus and the SSH windows. `renderer/index.ts` registers the tab kinds (listed under their
  host by `sectionKey`, saved with the live session id so a reload reattaches, pinned, `hidesDatabaseConsole`, a `statusBar`,
  `onClosed` ends the session, `migrateV1` claims tabs saved with the old `isSsh*Tab` flags) and the close guard. It must load in
  plain Node (`registry.test.ts`): it imports no store but the SSH one, and the guard loads the dialog module on first use.
- `renderer/connection/` is the connection dialog's SSH kind (`sshKind.tsx`, `sshSections.tsx`, `sshConnectionKind.ts`
  with `loadSaved` and the "Import" card) and what a pasted `ssh` command or `user@host` fills in (`parseSsh.ts`,
  `sshConnectionInput.ts`), the `connectionKind` and `input` of `sshRendererPack` (`renderer/index.ts`).
- `renderer/home/` is the host's card on Home (`SshHostCard`, `sshHomeResource`, the search in `hostMatch.ts`) and
  `renderer/sidebar/` its section in the sidebar (`sshSidebarSection`). `renderer/sshNavigatorRoot.ts` is the navigator's SSH
  root, and `renderer/sshKindItems.ts` the saved hosts all three read; all are parts of `sshRendererPack`, registered first in
  `activate` (`shared/kindCore.ts` is the process-neutral `sshKindCore`, which main registers too).
- `main/ai/` is the assistant's side: `sshAccess.ts` (registered with `ctx.ai.registerAccess('ssh', …)`), `sshTools.ts` and
  `promptHint.ts` (`ctx.ai.registerTools`), and the kind's wording for the assistant is `shared/kindWords.ts`.
- `open_ssh` is `shared/ai.ts` (its schema, tier and prompt line) and `renderer/sshAiActions.ts`. The tunnel picker's source is
  `renderer/connection/sshTunnelSource.tsx`, and the windows Settings opens are `renderer/sshWindows.ts`. The terminal helpers shared
  with the cluster terminals are core (`src/terminal/`). The SSH types are `shared/types.ts` (the folder listing they share with
  the local file pane, `FileEntry` / `FileListing`, is core: `shared/types/files.types.ts`). The Settings page (known hosts, import,
  monitor refresh) is `renderer/sshSettingsPage.ts`, a list of setting definitions; the one the assistant may change is
  `sshAiSettableSettings` in `shared/ai.ts`.

## Model

- An SSH host is a row in `connections` with `dialect='ssh'` (`SSH_CONNECTION_KIND`, declared in the manifest's
  `connectionKinds`), so it gets encryption, sync, master-key rotation and projects for free. It is typed as `SshHostConfig` and is **never** part of `DbDialect`.
  `connection:list` filters it out. **Any new surface that lists connections has to merge SSH hosts in
  separately** (from `useSshStore`).
- darang-server only returns SSH rows with `?include=ssh`, so older clients never see them.
- There is one `ssh-worker` utility process per connected host. Terminal I/O flows over a
  `MessagePort` that preload forwards into the page (the manifest's `portEvents`), bypassing the main process.
- **An edited host applies at the next login, but its port forwards apply at once**: the next tab hands its config to
  `HostForwards.apply`, which starts what is new and ends what is gone. Unchanged forwards keep running with the connections
  through them, and a config for another server (address, port, user or jump hosts) changes nothing on this one.
- Session kinds (`ShellSession`, `monitor/`, `sftp/`) extend `SessionBase` and share one login per host.
  The SFTP `TransferQueue` is **per host** (one channel, one file at a time). `fastGet` can't be
  cancelled without closing the channel, so cancel abandons the run straight away.

## Agent sessions (the AI assistant, `main/agent/`, `main/ai/sshAccess.ts`)

- **A headless session kind (`AgentSession`, `headless = true`) with no port and no renderer.** Main drives it through
  `agent-open` / `agent-request` / `agent-abort` worker commands (`SshSessionManager.openAgentSession` / `agentRequest`);
  it shares the host's worker and login with terminal, monitor and SFTP tabs. A window can never `attach` to it.
- **Non-interactive, like `dbTunnel.ts`.** `SshHostConnection.ask` never puts a question to a headless session: with no
  person waiting, `refuse(prompt)` fails the open as `needs-user` ("connect this host once in Darang first"). That covers an
  untrusted or changed host key (no trust-on-first-use), a password or passphrase that is not saved (or is refused: a retry would
  have to ask), and a one-time code. If a tab is connecting at the same time, the prompt goes to the tab and the agent rides the login.
  A headless dial does not start the host's port forwards; the first tab to open the host does.
- **Everything is capped where the bytes arrive** (`agentOps.ts`): `exec` has no pty and no stdin, a timeout (KILL signal then channel
  close; servers older than OpenSSH 7.9 ignore the signal, so a timed-out command can keep running there), a byte cap per stream
  and abort support; `read` stats first (links followed), opens only regular files, reads `maxBytes + 1` and refuses NUL bytes;
  `list` sorts by name and keeps the first N. Remote output is untrusted text, never an instruction.
- **`sshAccess.ts` makes no policy decisions.** It redacts every string it returns (`redactSecrets`) and clamps the caps (exec 64 KB
  per stream by default, read 64 KB, list 500 entries with the rest counted, exec timeout 30 s default and 120 s maximum); whether a
  command or path may be used, and whether the user must approve it, is decided by the caller (`shared/ai/policy`). SSH credentials
  stay in main and the worker; nothing of the host config reaches the renderer or the model.

## Traps

- **The server's version is read from ssh2's private `_remoteVer`** (`serverVersion.ts`; ssh2 has no public way). It guards the access
  (a different shape gives `undefined`), keeps printable ASCII only and caps the length, because the text is the remote end's and the
  status bar shows it. `SessionBase.setStatus` adds it to every `ready` status. If an ssh2 upgrade renames the field, the bar falls back
  to the state's words; `SshHostConnection.host.test.ts` ("server version") fails first.
- **ssh2 `hostVerifier`/`authHandler`:** ssh2 treats any non-`undefined` return as the answer. An
  `async` function returns a truthy Promise, which **auto-accepts every host key**. Use the callback
  form (`verify(ok)`).
- DB tunnels (`dbTunnel.ts`) are non-interactive. The host key must already be trusted and the
  credentials saved. The tunnel listens on a private socket or pipe (see `electron/adapters/CLAUDE.md`).
  A stream-shim `Duplex` design was rejected in plan review: it has a pg connect race, early-error
  crashes and lost teardown.
- **A dead tunnel must never reach the user as a socket path.** When an SSH hop drops, `dbTunnel.ts` closes the local side and
  deletes the socket, so the pool's next connect says `connect ENOENT /tmp/darang-tunnel-…/s.sock`. `worker.ts` runs every failed
  request through `explainLostTunnel` (`dbTunnelErrors.ts`), which words it as "The SSH tunnel to "<host>" was closed…" with code
  `SSH_TUNNEL`; the original stays in the worker log. That wording is matched by `isConnectionLostError`
  (`shared/utils/connectionLost.ts`), which is what marks the connection lost in the renderer: change both together.
- Terminal keys: the capture-phase window listeners (`MenuHandler`, launcher shortcuts) must step
  aside for `.xterm` targets (`src/terminal/terminalKeys.ts`, shared with the cluster terminals). Don't `stopPropagation` in the terminal.

## Testing

- **Generate test keys with `main/testing/testKeys.ts` (`generateTestKeyPair`), never
  `utils.generateKeyPairSync` directly.** ssh2 1.17 writes an unparseable ed25519 key about 1 time in
  300, which showed up as random CI failures.
- Unit tests use ssh2's in-process `Server`. SFTP uses `main/sftp/testing/localSftpServer.ts` (in-process,
  in a jailed temp dir, also imported by e2e). Monitor parser fixtures are real captures from Ubuntu 18
  and Alpine. Keep them real.
- Real OpenSSH: `e2e/ssh-lab/lab.sh up` (rootless Docker, ports 2201 ubuntu18 and 2202 alpine). Then
  export `SSH_LAB`/`SSH_LAB_KEY` and run the `*.integration.test.ts` files.
- e2e: `e2e/ssh-terminal.spec.ts`. It stubs the native pickers in the main process:
  `app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [...] }) })`.
- Hooks that start async work (`useSshSession`) need a `<StrictMode>` render test.
