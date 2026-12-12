# Plan 002: Make DeviceSDK discoverable and instantly usable by AI coding agents

> **Status 2026-12-12: DONE (phases 2-5).** Phase 1 (publish
> `@devicesdk/mcp` to the official MCP registry) remains REJECTED: plan 003
> deleted that package and the registry cannot list a self-hosted remote URL.
> The original plan text assumed `docs/public/`, a Vue docs site under
> `apps/website`, and four skills. The docs now live in `apps/docs` (Astro +
> Nimbus), the marketing site keeps `apps/website`, and the canonical skills
> live in the Claude Code plugin.

## Status

- **Priority**: P1
- **Effort**: M (phases 2-5, shipped independently)
- **Risk**: LOW (additive metadata, docs and a build-time copy step; no server,
  CLI, firmware or auth changes)
- **Depends on**: plan 003 (DONE)
- **Category**: dx / docs / direction
- **Planned at**: commit `321ef7e`, 2026-07-02
- **Updated**: 2026-12-12 after phases 2-5 landed

## Why this matters

DeviceSDK's growth channel is AI coding agents. An agent asked to "build an IoT
thing with a Pico" either knows DeviceSDK or it does not. The repo already had
`llms.txt`, per-page Markdown mirrors, an agentskills.io manifest, an MCP
endpoint at `/mcp`, and `devicesdk init` writing `AGENTS.md` and `.mcp.json`.
What was missing was distribution: installable skills, a README pointer, a
machine-readable link from HTML pages to their Markdown mirrors, and
structured data.

## Current state (2026-12-12)

Verified against `main`:

- **Public repo**: `github.com/device-sdk/devicesdk`.
- **MCP**: built into `apps/server` at `POST /mcp` (Streamable HTTP, OAuth 2.1
  over HTTPS or localhost, Bearer API tokens on plain-HTTP LAN). The catalogue
  has 26 tools: 24 REST-backed or execution tools plus `devicesdk_docs_search`
  and `devicesdk_docs_read`. `devicesdk_simulate` is on `main`.
- **Claude Code plugin**: `plugins/devicesdk/` (canonical skills, manifest,
  MCP config, `device-doctor` agent) and `.claude-plugin/marketplace.json` at
  the repo root.
- **Agent-skills manifest**: `apps/website/generate-agent-skills.js` reads
  `plugins/devicesdk/skills/`, copies it into
  `static/.well-known/agent-skills/` at build time, and writes `index.json`.
  The mirror is gitignored.
- **Docs**: `apps/docs` (Astro/Nimbus) at `docs.devicesdk.com`, with
  `rel="alternate" type="text/markdown"` on docs leaves from
  `BaseLayout.astro`. `apps/website` is the marketing site only.
- **Structured data**: `apps/website/src/composables/useSiteHead.ts` emits
  `Organization`, `WebSite` and `SoftwareApplication` on the home page;
  `apps/docs/src/lib/faq-jsonld.ts` emits `FAQPage` for
  `/resources/faq/`.
- **README**: the "For AI agents" section exists and points at MCP, the
  plugin, scopes, the CLI `--json` contract, and the docs mirrors.
- **llms.txt**: `apps/website/src/llms.txt`, `apps/docs/src/pages/llms.txt.ts`
  and `llms-full.txt.ts` describe the current MCP surface, plugin and CLI.

## Shipped phases

### Phase 1 - REJECTED

The official MCP registry has no useful entry for a purely self-hosted remote.
Do not touch `.github/workflows/release.yml` for this.

### Phase 2 - Claude Code plugin + marketplace (DONE)

- `.claude-plugin/marketplace.json` lists `plugins/devicesdk`.
- `plugins/devicesdk/.claude-plugin/plugin.json` declares metadata and
  `userConfig` prompts for the server URL, an optional plain-HTTP LAN URL, and
  an optional sensitive API token.
- `plugins/devicesdk/.mcp.json` declares two servers: `devicesdk` for the
  OAuth-capable URL and `devicesdk-lan` for the token header. The LAN entry is
  unconfigured and idle while its URL is blank.
- Seven skills: `devicesdk-onboard`, `devicesdk-deploy`, `devicesdk-debug`,
  `devicesdk-api`, `devicesdk-cli`, `devicesdk-firmware`,
  `devicesdk-overview`. They cite only tools present in `catalog.ts` and
  `docsTools.ts`; `packages/cli/src/plugin-skills.test.ts` enforces that.
- `agents/device-doctor.md` is a read-only triage subagent.
- Hooks are intentionally omitted; nothing needs to run on every edit.
- Validated locally with `claude plugin validate ./plugins/devicesdk` and
  `claude plugin validate .`.

### Phase 3 - Agent-facing README (DONE)

`README.md` has a "For AI agents" section covering MCP, the plugin, scopes,
`dry_run`/`confirm`, prompts/resources, the CLI JSON contract, docs mirrors, and
the rule that device logs and KV values are untrusted.

### Phase 4 - Markdown alternates (DONE)

`apps/docs/src/layouts/BaseLayout.astro` emits
`<link rel="alternate" type="text/markdown" href=...>` for every docs leaf that
has an `index.md` mirror. The Vue website no longer hosts docs.

### Phase 5 - Structured data (DONE)

- `SoftwareApplication` is part of the home page JSON-LD in
  `apps/website/src/composables/useSiteHead.ts`.
- `FAQPage` is generated from the FAQ page's own Markdown by
  `apps/docs/src/lib/faq-jsonld.ts` and injected through the page `head`.

## Done criteria

- [x] `jq -e '.plugins[0].source' .claude-plugin/marketplace.json` prints
  `./plugins/devicesdk`
- [x] `plugins/devicesdk/skills` contains the seven skill dirs; the old tracked
  copies under `apps/website/static/.well-known/agent-skills` are gone
- [x] `node generate-agent-skills.js` writes seven entries
- [x] `grep -n "## For AI agents" README.md` hits once
- [x] Built docs contain the `text/markdown` alternate link
- [x] Built website home contains `SoftwareApplication`; built FAQ page contains
  `FAQPage`
- [x] A changeset bumps `@devicesdk/website` (patch)
- [x] `pnpm lint` exits 0
- [x] `plans/README.md` status row updated

## Maintenance notes

- Edit skills only in `plugins/devicesdk/skills/`; the static mirror is a build
  product.
- Bump the plugin `version` when skills or MCP config change. Changesets does
  not manage it.
- Do not claim the plugin is in Anthropic's directory. It is installed from the
  repository or a local path.
- Every `devicesdk_*` name in a skill must exist in `catalog.ts` or
  `docsTools.ts`; the catalog test fails on a stale citation. Include
  `devicesdk_simulate` only after it is on `main`, as it now is.
- Keep the site docs and the plugin skills in step: the `devicesdk-cli`,
  `devicesdk-api` and `devicesdk-firmware` skills duplicate a small amount of
  reference material.

## Appendix: maintainer outreach (human tasks)

1. **awesome-selfhosted** in the IoT category.
2. **awesome-mcp-servers** lists, describing the server-bundled `/mcp`
   endpoint. The official MCP registry is not applicable.
3. **selfh.st / r/selfhosted / Home Assistant community forum** launch posts.
4. **GitHub repo polish**: topics such as `agents`, `llm`, `claude`; social
   preview; pin the "For AI agents" anchor.
5. **Anthropic plugin directory** submission if and when the project chooses to
   do it; this plan does not publish anywhere.
