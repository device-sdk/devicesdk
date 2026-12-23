# Contributing to DeviceSDK

DeviceSDK is free, open-source, and self-hosted. We welcome contributions - bug
fixes, features, documentation, firmware improvements, and issue reports.

This guide covers how to get started, the conventions we follow, and how to open
a pull request.

## Table of contents

- [Prerequisites](#prerequisites)
- [Repository layout](#repository-layout)
- [Development workflow](#development-workflow)
- [Linting and type checking](#linting-and-type-checking)
- [Tests](#tests)
- [Changesets](#changesets)
- [Opening a pull request](#opening-a-pull-request)
- [License](#license)

## Prerequisites

- [Node.js](https://nodejs.org/) 22+
- [pnpm](https://pnpm.io/) 9.x
- [Bun](https://bun.sh/) 1.3.14+ (server runtime only)

## Repository layout

This is a pnpm + Turborepo monorepo:

| Path | Package | Purpose |
|---|---|---|
| `apps/server` | `@devicesdk/server` | Bun backend: REST API, device WebSockets, dashboard hosting, bundled MCP server (`/mcp`) |
| `apps/dashboard` | `@devicesdk/dashboard` | Vue 3 + Quasar dashboard SPA |
| `apps/website` | `@devicesdk/website` | Vue 3 + Vite SSG marketing and docs site |
| `apps/simulation` | `@devicesdk/simulation` | CLI dev simulator UI |
| `packages/core` | `@devicesdk/core` | Shared types and `DeviceEntrypoint` base class (published to npm) |
| `packages/cli` | `@devicesdk/cli` | `devicesdk` CLI (published to npm) |
| `packages/typescript-config` | `@repo/typescript-config` | Shared tsconfig base |
| `firmware/esp32`, `firmware/pico` | - | ESP32 / Pico W firmware |
| `examples/*` | - | Example device projects |

The canonical developer guide is [`AGENTS.md`](./AGENTS.md). Read it before
making non-trivial changes, especially for server endpoints, the database layer,
firmware, or Vue components.

## Development workflow

1. Fork the repository and create a feature branch. Do not commit directly to
   `main`.
2. Install dependencies:
   ```bash
   pnpm install
   ```
3. Build the workspace:
   ```bash
   pnpm build
   ```
4. Run the server and dashboard locally:
   ```bash
   pnpm local
   ```
   The server starts on `https://localhost:8080` with built-in TLS (the
   generated CA is `apps/server/data/tls/ca.pem`; copy it over a channel you
   already trust and set `NODE_EXTRA_CA_CERTS` before running the CLI, or use a
   reverse proxy with a publicly trusted certificate). The first account you
   register becomes the admin.

   The dashboard development server reads `apps/dashboard/src/config/apiHost.ts`,
   which defaults to `http://localhost:8080`, so dashboard development needs an
   explicit plaintext server:

   ```bash
   ENV=local TLS_ENABLED=0 DEVICESDK_ALLOW_PLAINTEXT=1 pnpm --filter @devicesdk/server dev
   ```

   The root `local:login`/`local:deploy` scripts pin
   `https://localhost:8080`, so in plaintext mode invoke the CLI directly instead:

   ```bash
   DEVICESDK_API_URL=http://localhost:8080 pnpm --filter @devicesdk/example-basic exec devicesdk login
   DEVICESDK_API_URL=http://localhost:8080 pnpm --filter @devicesdk/example-basic run deploy
   ```

## Linting and type checking

We use Biome for TypeScript/JSON in `apps/server`, `apps/simulation`,
`packages/core`, and `packages/cli`; ESLint for `apps/dashboard`; and `tsc` for
type checking across the workspace.

Before committing, run:

```bash
pnpm lint
pnpm check-types
```

Fix any failures. The repo includes a husky + lint-staged pre-commit hook that
runs the relevant linters automatically.

## Tests

Server tests run on Bun, CLI and core tests on Vitest, and dashboard component
tests on Vitest. Dashboard E2E tests use Playwright and require installed
browsers; they run separately from the unit suite.

```bash
# All unit tests across the workspace (no Playwright/browsers)
pnpm test

# Server unit tests
pnpm --filter @devicesdk/server test

# CLI unit tests
pnpm --filter @devicesdk/cli test

# Core unit tests
pnpm --filter @devicesdk/core test

# Dashboard component tests
pnpm --filter @devicesdk/dashboard test:unit

# Dashboard E2E tests (requires Playwright browsers)
pnpm --filter @devicesdk/dashboard test:e2e
```

Add tests alongside the code you change when possible.

## Changesets

User-visible changes require a changeset. We use `@changesets/cli` to manage
versions and changelogs.

Create a changeset early in your branch:

```bash
pnpm changeset
```

Select every workspace package your change touches. The changeset "Version
packages" PR will bump versions and update `CHANGELOG.md` files automatically.

Never set a `major` version bump without explicit maintainer approval.

## Firmware CI (ESP32) cost model

`firmware-esp32.yml` runs on GitHub-hosted `ubuntu-latest` in the official
`espressif/idf:v5.5.1` container, pinned by digest. The old workflow built all
three targets on every PR/push, which is expensive in hosted minutes; by
default the workflow now does the minimum useful work:

| Event | Jobs |
|---|---|
| `pull_request` | BUILD_SEQ gate, host gtests, Python tests, one representative target (`esp32c61-8mb`) |
| push to `main`, no release pending | BUILD_SEQ gate, host gtests, Python tests (no ESP-IDF target build) |
| push to `main` with `needs-release.publish == 'true'` | gate/tests, full three-target build, artifact validation, host attestation on `main`, publish |
| `workflow_dispatch` | gate/tests, full three-target build/validation/attestation (publish only with `publish=true` on `main`) |

Only `.github/workflows/firmware-esp32.yml`, `firmware/esp32/**` and
`firmware/scripts/**` trigger the workflow. ccache, managed components, gtest
deps and pip wheels are cached; `validate-artifacts` (full 12-asset validation)
runs after the full build, not after the single-target PR build. `publish-release`
waits for both `validate-artifacts` and `attest`, and verifies the artifact's
SHA256SUMS before uploading. `docker.yml` waits for a bumped firmware release
only when this merge bumped its version, aborts only when the firmware workflow
is confirmed finished without publishing, and otherwise waits until its
deadline.

To run the full three-target build manually without publishing:

```bash
gh workflow run firmware-esp32.yml --ref main -f publish=false
```

See `AGENTS.md` (Firmware ESP32 CI cost policy) for the publish guards.

## Opening a pull request

1. Make sure your branch is up to date with `origin/main`.
2. Run `pnpm lint`, `pnpm check-types`, and the relevant tests.
3. Include a changeset if the change is user-visible.
4. Open a pull request against `main` with a clear description of the change,
   the motivation, and any testing you performed.
5. Keep the change focused and minimal. If you are fixing multiple unrelated
   issues, consider separate pull requests.

## License

By contributing to DeviceSDK, you agree that your contributions will be
licensed under the [AGPL-3.0-only](./LICENSE) license.
