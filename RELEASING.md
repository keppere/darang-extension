# Releasing extensions

Only the maintainer releases. Every step that signs, uploads or changes the catalog runs in a protected GitHub
environment and waits for the maintainer's approval.

| Workflow                                 | Runs on                  | Environment | Secrets it can read                                         |
| ---------------------------------------- | ------------------------ | ----------- | ----------------------------------------------------------- |
| `publish.yml`, manual run                | any branch, as a dry run | none        | none (builds with the test key)                             |
| `publish.yml`, tag `ext/<id>/v<version>` | the tag                  | `release`   | signing key, releases token, admin token, macOS certificate |
| `publish-store.yml`                      | `main`                   | `store`     | releases token, admin token                                 |
| `revoke.yml`                             | `main`                   | `store`     | admin token                                                 |

The `release` environment deploys from `main` and `ext/*/v*` tags only. The `store` environment never holds the signing key.

## Publishing a version

1. No app release that matches the version's `engines.darang` may lack this repo's key (`darang-extension-2026-12`) in its
   trusted key list. Apps before 1.7.0 lack it: what needs host API 2.63 or newer is never offered to them, so it can be
   published before the app that runs it. SQLite must be: the app's installer carries the published package.
2. Bump `version` in `<id>/manifest.ts` and merge it to `main`.
3. Try it: run `publish.yml` by hand on `main` with the tag `ext/<id>/v<version>`. It builds every platform with the
   test key and prints the uploads and the catalog registration. Nothing is uploaded.
4. Tag and push: `git tag ext/<id>/v<version> && git push origin ext/<id>/v<version>`. Approve the `release`
   deployment. Every job builds the commit the tag pointed at when the run started.

An extension's release never becomes the "Latest" release of `keppere/darang-releases`: the app reads its own updates from
that one. If it ever points at an extension, every app shows "Update error"; put it back with
`gh release edit v<app version> --repo keppere/darang-releases --latest`.

A version is published once. If its files are already on the release with other contents, the publish fails: bump the
version. A re-run of a failed publish skips the files already uploaded with the same contents and finishes the rest.

## A bad version

1. Run `revoke.yml` with the extension id and the version, first as a dry run, then with `dry_run` unticked, and
   approve the `store` deployment. The catalog stops offering that version within a minute and falls back to the
   newest one not withdrawn. An app stops it when it next reads the catalog, which an open app does after about a day
   at the latest (sooner when a signed-in one syncs). A package that can't be unloaded while the app runs stops at the
   next start.
2. Fix it in a new version and publish that. The withdrawn version's files stay where they are and are never replaced.

## A leaked signing key

Act on all of these the same day:

1. Remove `DARANG_EXT_SIGNING_KEY` from the `release` environment, so nothing more can be signed with it.
2. Withdraw every version signed with the key with `revoke.yml`, newest first.
3. Make a new key with the app repo's `newReleaseKey.mjs`, add it to the app's trusted key list and remove the leaked
   one, and ship that app release. Apps on it refuse anything signed with the leaked key, including packages already
   installed.
4. Put the new key in the `release` environment and publish a new version of each extension.

Packages signed with the app repo's own key (`darang-ext-2026-12`) are not affected, and the other way round.

## Leaked tokens

- `DARANG_RELEASES_TOKEN`: revoke it on GitHub, make a new fine-grained token with contents write on
  `keppere/darang-releases` only, and set it in both environments. Check that repo's releases and `media/` for changes
  you didn't make.
- `EXTENSIONS_ADMIN_TOKEN`: rotate it on the server and set the new value in both environments. The app trusts
  signatures, not the server, so a leaked admin token can withdraw versions but can't make an app run unsigned code.
