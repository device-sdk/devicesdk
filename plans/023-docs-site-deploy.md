# I13 - Deploy automatico de docs e website na main

> Nota: a seccao I13 nao existe em `plans/016-agent-first-revamp.md` no commit
> base; o desenho segue o brief aprovado do operador.

## Objectivo

Os workflows `.github/workflows/docs-deploy.yml` e
`.github/workflows/website-deploy.yml` deixam de estar limitados a pushes com
`chore: version packages` e passam a fazer build + deploy automaticamente em
cada push para `main` que toque nos respectivos paths. `workflow_dispatch`
continua disponivel.

## Desenho

- **Deploy Docs** (`apps/docs` -> Cloudflare Worker `devicesdk-docs`):
  - `push` para `main` com paths: `apps/docs/**`, `turbo.json`, workflow, e
    configuracao partilhada (`package.json`, `pnpm-lock.yaml`,
    `pnpm-workspace.yaml`, `.nvmrc`).
  - `workflow_dispatch` manual sem alteracoes.
  - `concurrency: docs-deploy-${{ github.ref }}`, `cancel-in-progress: false` (um deploy
  em curso termina; pedidos pendentes sao substituidos).
  - `permissions: contents: read` (deploy usa secrets Cloudflare apenas).
  - Build (`turbo run build --filter @devicesdk/docs`) antes do deploy
    (`pnpm --filter @devicesdk/docs run deploy`).
- **Deploy Website** (`apps/website` -> Cloudflare Worker `devicesdk-website`):
  - `push` para `main` com paths: `apps/website/**`, fontes que mudam o
    OpenAPI consumido pelo site (`apps/server/src/**`,
    `apps/server/scripts/generate-openapi.ts`,
    `apps/server/scripts/build-docs-index.ts`, `apps/server/package.json`),
    `packages/core/**`, `firmware/**`, `plugins/devicesdk/skills/**`,
    `turbo.json`, workflow e configuracao partilhada (root package/lock/workspace
    e `.nvmrc`).
  - `workflow_dispatch` manual.
  - `concurrency: website-deploy-${{ github.ref }}`, `cancel-in-progress:
    false` (deploy em curso termina); `permissions: contents: read`.
  - `turbo run build --filter @devicesdk/website` constroi primeiro a
    dependencia `@devicesdk/server#build` (OpenAPI) definida no `turbo.json`;
    o deploy so corre depois do build.
- **Secrets/vars:** ambos usam `secrets.CLOUDFLARE_API_TOKEN` e
  `secrets.CLOUDFLARE_ACCOUNT_ID`; nao ha variables de repositorio.
- **Sem novos secrets/tokens.** A integracao para `main` fica dependente do
  scope `workflow` no `gh` (o push por SSH em fast-forward e a via permitida
  para alteracoes de workflow).

## Validacao

- Parse YAML dos dois workflows e, se disponivel localmente em `/srv/dev` sem
  instalacao global, `actionlint`.
- Confirmar triggers `paths`, ausencia do gate `chore: version packages`,
  concurrency, permissions e ordem build -> deploy.
- `gh secret list` / `gh variable list` apenas para inventario de nomes.
