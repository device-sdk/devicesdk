# I12 (F7.7) - Endpoint Prometheus `/metrics`

## Objectivo

Expor metricas agregadas do servidor no formato de texto Prometheus 0.0.4 em
`GET /metrics`, desligado por defeito e sempre autenticado quando ligado.

## Autenticacao: token dedicado bearer (Opcao escolhida)

- `METRICS_TOKEN` (env) ou `METRICS_TOKEN_FILE` (ficheiro, ideal para Docker
  secrets/systemd credentials; env tem precedencia). Sem nenhum dos dois, o
  endpoint esta **desligado** e responde 404.
- Quando ligado, exige `Authorization: Bearer <token>` dedicado. Sem header ou
  token errado -> 401 com `WWW-Authenticate: Bearer realm="metrics"`.
  Comparacao em tempo constante: SHA-256 de ambos os tokens + `timingSafeEqual`
  (evita fuga pelo comprimento e por early-return).
- Justificacao: um scraper Prometheus nao e um utilizador/API token; um token
  dedicado pode ser rotacionado/montado por ficheiro sem criar contas nem
  scopes, e nao da a nenhum token `read` existente acesso as metricas do
  servidor inteiro. Um scope dedicado exigiria alargar o modelo de scopes, a
  UI de tokens, OAuth e a CLI, e um token de utilizador ficaria ligado a um
  projecto embora as metricas sejam globais. O token dedicado e menos
  privilegiado e mais simples de operar.
- Nao ha porta nova: o endpoint vive no mesmo listener do servidor. Na
  instalacao de referencia nao se abre porta na firewall; o scrape deve ser
  feito via loopback (ex.: `127.0.0.1:8080`) ou por um proxy autenticado.
  Nunca expor `/metrics` publicamente.

## Formato e metricas (text exposition 0.0.4)

Content-Type `text/plain; version=0.0.4; charset=utf-8`, linhas `# HELP` e
`# TYPE` para cada metrica. Sem labels de alta cardinalidade nem PII: nenhum
label com user/device/project/email; apenas `devicesdk_build_info{version="..."}`
(constante de build).

- `devicesdk_build_info{version}` gauge 1 - info de build.
- `devicesdk_devices_total` gauge - total de devices.
- `devicesdk_devices_connected` gauge - devices com `connected = 1`.
- `devicesdk_devices_with_error` gauge - devices com `last_error_at` definido.
- `devicesdk_messages_in` / `devicesdk_messages_out` gauge - soma das buckets
  retidas de `device_usage` (janela de retencao ate 7 dias); tambem
  `devicesdk_bytes_in`, `devicesdk_bytes_out`, `devicesdk_cron_fires`,
  `devicesdk_connected_seconds`.
- `devicesdk_error_logs` gauge - linhas `level = 'error'` retidas em
  `device_logs` (retencao 24h).
- OTA (tabela `ota_attempts`): `devicesdk_ota_requests_total`,
  `devicesdk_ota_successes_total` (`committed`),
  `devicesdk_ota_failures_total` (`failed`/`rolled_back`) e
  `devicesdk_ota_active` gauge (`offered`/`downloading`/`verifying`).
- Backups: `devicesdk_backups_last_success_timestamp_seconds` gauge (ultimo
  archive normal `backup-*` em `DATA_DIR/backups`, 0 se nenhum) e
  `devicesdk_backup_failures_total` counter (falhas desde o arranque do
  processo; incrementado no servico de backup em qualquer erro).
- Sem metricas por projecto/device/user: agregacao global apenas.

## Implementacao

- `config.ts`: `metricsToken: string | null` lido de `METRICS_TOKEN` /
  `METRICS_TOKEN_FILE`; nunca logado. `METRICS_TOKEN_FILE` configurado mas
  ilegivel falha no boot com erro claro.
- `foundation/prometheus.ts`: auth em tempo constante, recolha SQLite/backups e
  renderizacao text exposition; estado de falhas de backup no modulo.
- `endpoints/metrics/prometheus.ts` + registo `GET /metrics` em `index.ts`
  (fora de `/v1`, com auth propria); `NON_V1_ROUTE_POLICIES` declara policy
  `dedicated-token` (nao publica).
- `backup/service.ts`: incrementa contador de falhas em erro de
  `createBackup` (incluindo `BackupBusyError`).

## Docs e testes

- Docs: pagina de monitorizacao com configuracao, exemplo de `scrape_configs`
  com `authorization.credentials_file`, aviso de loopback/proxy e firewall.
- Testes server: config env/file/precedencia; e2e desativado 404, sem token 401,
  token errado 401, token correto 200 com formato valido, metricas semeadas
  (devices, usage, erros, OTA, backup sucesso/falha), sem labels PII; unit do
  render/compare.
- Changeset minor `@devicesdk/server`. Sem dashboard (nao se aplica).
