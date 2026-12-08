<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.svg" />
    <img src=".github/assets/banner.svg" alt="pipaya marketplace" width="100%" />
  </picture>

  <p><b>English</b> · <a href="README.ko.md">한국어</a></p>

  <p>
    <a href="https://github.com/dohwi/pipaya" target="_blank" rel="noreferrer"><img src="https://img.shields.io/badge/Made_for-pipaya-F08A24?style=flat-square" alt="pipaya" /></a>
    <a href="https://bun.sh" target="_blank" rel="noreferrer"><img src="https://img.shields.io/badge/Bun-1.3-000000?style=flat-square&logo=bun&logoColor=white" alt="Bun" /></a>
    <a href="https://www.typescriptlang.org" target="_blank" rel="noreferrer"><img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" /></a>
    <a href="https://github.com/dohwi/pipaya-marketplace/actions/workflows/validate.yml" target="_blank" rel="noreferrer"><img src="https://img.shields.io/github/actions/workflow/status/dohwi/pipaya-marketplace/validate.yml?branch=main&style=flat-square&label=validate" alt="validate" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow?style=flat-square" alt="MIT License" /></a>
  </p>
</div>

The public catalog of [pipaya](https://github.com/dohwi/pipaya) extensions. `marketplace.json` is the index; each extension is listed as one folder of a GitHub repository. The default ones all live in one repository, [pipaya-extensions](https://github.com/dohwi/pipaya-extensions).

> [!WARNING]
> Server extensions run **with the server's full privileges**. Read the code before you install one.

## Catalog

| Extension | Kind | Version | What it does |
|---|---|---|---|
| [quota-monitor](https://github.com/dohwi/pipaya-extensions/tree/main/quota-monitor) | client | 0.6.6 | Claude, GPT and Antigravity quota gauges in the header (needs the `ui-components` permission) |
| [server-sync](https://github.com/dohwi/pipaya-extensions/tree/main/server-sync) | server | 0.17.1 | Keeps two pipaya servers in step (settings, extensions, skills, models) |

## Features

- **Two kinds**: `server` extensions (hooks, tools, `/commands`) and `client` extensions (UI packages)
- **Single index**: a tiny `marketplace.json` plus a generated `index.json`, no registry service to run
- **Reviewed in CI**: duplicate ids, folder paths, pinned tags and commits or `sha256` are checked, and `index.json` must match its sources
- **Plain CLI**: `list`, `install`, `remove`; no dependencies besides Bun

## Install an extension

In the pipaya app: **Settings → Extensions → Marketplace**. Client extensions install from there (permissions are shown first); server extensions show the command below.

Requires [Bun](https://bun.sh).

```bash
git clone https://github.com/dohwi/pipaya-marketplace && cd pipaya-marketplace

bun scripts/market.ts list
bun scripts/market.ts install server-sync    # copies one extension's folder to ~/.pipaya/extensions/server-sync
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" http://<server>/server-extensions/reload

bun scripts/market.ts install quota-monitor  # saves quota-monitor.json, import it in the pipaya app
bun scripts/market.ts remove server-sync
```

Set `PIPAYA_MARKET_URL` to a raw `index.json` URL to read a remote catalog.

## Adding an extension

`marketplace.json` only says **where** an extension lives. Name, version, description and author are read from the extension itself, and the license from its GitHub repository.

```json
{ "id": "my-ext", "kind": "server", "repo": "me/my-extensions", "dir": "my-ext", "ref": "my-ext-v1.0.0", "commit": "…" }
{ "id": "my-ui", "repo": "me/my-extensions", "dir": "my-ui", "ref": "my-ui-v1.0.0", "sha256": "…" }
{ "id": "solo", "kind": "server", "repo": "me/pipaya-extension-solo", "ref": "v1.0.0", "commit": "…" }
```

`repo` is the repository and `dir` a folder inside it; leave `dir` out when the extension is the whole repository. When one repository holds several extensions, tag releases `<id>-v<version>` so each one versions on its own.

- **Server extension**: put `index.ts` and `package.json` (`name`, `version`, `description`, `license`, `author`) in the folder (or at the repository root). Tag a release, then run `bun scripts/pin.ts my-ext my-ext-v1.0.0` to record the commit the tag points to; CI and the installer refuse it if the tag later moves. Installing copies that folder only.
- **Client extension**: tag a release that contains `<dir>/dist/<id>.json`, then run `bun scripts/pin.ts my-ui my-ui-v1.0.0` to record the tag and its `sha256`. `ref` must be a tag or commit, never a branch.
- Run `bun scripts/build-index.ts` and commit the generated `index.json` (the app reads it; CI fails when it is stale).
- **Updates follow the tags.** Once listed, a new tag `<id>-v<x.y.z>` is all it takes: the `bump` workflow pins the newest one and rebuilds `index.json` (hourly, on a release notice, or `bun scripts/bump.ts` locally). It never moves a listing back, and skips pre-releases.
- **Retiring one.** Keep the listing (older apps still install it) and add `"deprecated": "<why, one line>"`, plus `"replacedBy": "<id>"` when another listing takes its place. The index carries both; the app shows the retired card after the live ones and points to the replacement.
- **Canary channel.** `canary.json` lists only what differs for canary apps: an entry with an existing id is merged over that listing (e.g. another `ref` + `sha256`) or drops it with `"removed": true`, a new id is a full listing added at the end. `build-index.ts` and `bump` write `canary-index.json` from `marketplace.json` + `canary.json`, so canary keeps every stable listing current; `index.json` never sees the overrides.

## Project structure

```
pipaya-marketplace/
├── marketplace.json      # where each extension lives (hand-written)
├── index.json            # generated: names, versions, licenses
├── canary.json           # canary-only overrides and additions (hand-written)
├── canary-index.json     # generated: stable + canary.json, read by canary apps
├── scripts/              # market.ts CLI, build-index.ts, pin.ts, bump.ts, tests
└── .github/              # CI and README assets
```

## Contributing

Add your extension and an entry to `marketplace.json`, run `bun test && bun scripts/validate.ts`, then open a PR. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
