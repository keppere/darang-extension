# darang-extension

The extensions of Darang, a desktop database app: database dialects (D1, DuckDB,
Elasticsearch, SQL Server, MySQL, PostgreSQL, Redis, SQLite), Kubernetes, SSH, dashboards, notebooks, whiteboards and
universes. Each folder is one extension. The app installs them as signed `.dxt` packages from its extension catalog.

The app itself is closed source. `sdk/` is the part of it extensions build against: the types of the host modules
(`@host/*`), the shared source extensions import, the build tools and a test kit. It is exported from the app at a given
host API version (`sdk/sdk.json`) and only changes when the app's extension API does.

## Working on it

```sh
npm ci
npx tsc -p .          # type check against sdk/
npx eslint .          # lint
npx vitest run        # tests
node sdk/tools/build.mjs --out out-ext   # build every package (DARANG_TEST_KEYS=1 signs with a test key)
```

Tests named `*.host.test.ts(x)` and `*.integration.test.ts` need the app or live databases and run in the app's own CI.

## Contributing

This repo is open source so its builds run in the open, but it does not accept outside contributions: pull requests
from forks are closed automatically. See [CONTRIBUTING.md](CONTRIBUTING.md).
Security issues go through [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)

<!-- Test pull request for CI; closed without merging. -->
