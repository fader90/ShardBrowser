# ShardX

ShardX is a workspace for the desktop browser launcher, web assistant, AI assistant service, and local license deployment tools.

## Branch And Packaging Guide

- [Branch roles and retained history](BRANCHES.md): `main` contains the product source; the Windows cache branch is retained for packaging infrastructure.
- [Packaging instructions](ShardBrowser/docs/PACKAGING.md): use `npm run package:win` from pushed `main`; do not build each feature branch with a separate Windows cache.
- Local delivery files: `artifacts/archive/current/packages/desktop/` (ignored by Git).

## Workspace layout

- `ShardBrowser/` - Tauri desktop application and bundled browser assistant.
- `liaoyi-ai-assistant-docker/` - Docker service for the AI assistant.
- `local-deploy/` - Local license server deployment files.
- `shardx-web-assistant-local/` - Standalone browser assistant source.
- `reverse-worklog/` - Analysis notes and supporting documentation.

## Development

The desktop application is in `ShardBrowser/`:

```sh
cd ShardBrowser
npm install
npm run check:i18n
npm run build
```

Rust desktop builds require a current Rust toolchain and the platform dependencies described in `ShardBrowser/README.md`.

## Repository hygiene

Dependencies, build output, release archives, local credentials, cookies, and runtime databases are ignored by the root `.gitignore`. Use the example environment files when configuring local services.
