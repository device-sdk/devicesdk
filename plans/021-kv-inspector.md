# I11 (F7.3) - Inspetor de KV read-only

## Objectivo

Expor de forma **so de leitura** o estado persistido por `DEVICE.kv` no
`device_kv`, com paginacao e limites seguros, um painel no dashboard e uma
ferramenta MCP de leitura. Nunca escreve nem apaga linhas. A parte de delete do
plano 012 antigo fica deliberadamente fora: o pedido I11 actual e read-only.

## REST

- `GET /v1/projects/:projectId/devices/:deviceId/kv`
  - Query: `prefix` opcional (max 128 chars), `cursor` opcional (opaco),
    `limit` inteiro 1..100 (default 50).
  - Ordenacao por `key ASC` (BINARY). Paginacao keyset: cursor = base64url da
    ultima key devolvida; `WHERE key > ?` + `LIMIT limit + 1`; resposta com
    `next_cursor` (null na ultima pagina) ou 400 `invalid_cursor`.
  - Valores sao TEXT JSON como guardados; cada valor e truncado a
    `KV_INSPECTOR_MAX_VALUE_BYTES = 4096` bytes UTF-8 com
    `truncated: boolean` e `value_bytes` (tamanho original). A resposta inclui
    `max_value_bytes` para o cliente saber o limite.
  - Chaves `__internal:*` ficam sempre fora do resultado e nunca contam para a
    paginacao.
- `GET /v1/projects/:projectId/devices/:deviceId/kv/:key` (e equivalente
  `GET .../kv?key=...` para keys com `/`), devolve `{ entry, max_value_bytes }`
  com a mesma truncagem sinalizada; key inexistente ou `__internal:*` -> 404
  generico "KV key not found" (sem revelar se a chave interna existe).
- **Isolamento**: ambos usam `resolveProjectAndDevice` (projecto por
  `user_id + project_slug`, device por `project_id + device_slug`). Projecto ou
  device de outro utilizador, ou inexistente, dao o mesmo 404 sem corpo com
  dados. Sem token -> 401. Token sem `read` -> 403.
- **Decisao de scope: `read` em vez de `kv:read` dedicado**: usa o scope
  existente `read` (policy `read` em `ROUTE_SCOPES` e `TOOL_SCOPES`).
  Justificacao:
  - `read` ja cobre projectos, devices, logs, estado, scripts e chaves de env;
    o KV e estado do projecto e os tokens `read` existentes ja sao o mecanismo
    de minimo privilegio disponivel.
  - Um `kv:read` dedicado obrigaria a alargar o modelo de scopes, UI de tokens,
    OAuth, CLI e os testes de compatibilidade, sem ganho real de isolamento:
    a autorizacao e sempre por dono do projecto e quem tem `read` ja consegue
    ler logs/estado/scripts do mesmo device. Um token que nao possa ler estado
    do device tambem nao deve poder ler o KV; para separar esse caso seria
    preciso um modelo de scopes por recurso mais amplo, fora do ambito I11.
  - O risco de valores sensiveis no KV e mitigado por documentacao explicita e
    aviso visivel na UI; o inspector nunca escreve.
- `device_kv` nao e alterado; nao ha migracao nem endpoint de escrita/delete.

## MCP

- Um unico tool read-only `devicesdk_device_kv` (scope `read`), com
  `projectId`, `deviceId`, e opcionalmente `key` (leitura de uma chave),
  `prefix`, `cursor`, `limit`. Reentra no REST via loopback e marca os valores
  como `content_trust: "untrusted"` / `untrusted_fields`.
- Anotacoes `readOnlyHint: true`, `destructiveHint: false`,
  `openWorldHint: false`, `idempotentHint: true`.
- Actualizar o catalogo/documentacao MCP e os testes de contratos/contagem.

## Dashboard

- Nova tab **Storage** em `DeviceDetailsPage.vue`, renderizada por
  `DeviceKvPanel.vue` (lazy: so carrega quando a tab e aberta).
- Lista keys com `prefix` filter, paginacao "Load more" via `next_cursor`,
  valor formatado (`formatKvValue`: pretty JSON, raw fallback, `null`),
  indicador de truncagem e dialogo/detalhe para ver o valor recebido.
- Aviso visivel: o KV e escrito por scripts e pode conter dados sensiveis;
  o painel e somente de leitura e mostra apenas o que o servidor devolver
  (valores acima do limite aparecem truncados).
- Nunca ha botoes de escrita/delete.

## Docs e changeset

- Documentar o inspector, limites/truncagem, scope `read`, aviso de dados
  sensiveis e o tool MCP em `apps/docs` (concepts/env/device API ou pagina
  propria, mcp.md e indice/cli se aplicavel).
- Changeset minor para `@devicesdk/server` e `@devicesdk/dashboard`.

## Testes

- Server e2e: lista vazia, ordenacao/paginacao cursor, prefixo (incluindo
  caracteres especiais e case-sensitive), exclusao de `__internal:*`, limite
  maximo, truncagem UTF-8 com flag e `value_bytes`, leitura de uma chave,
  key inexistente/internal 404, validacao de query/cursor 400, scope read
  (write-only 403, sem token 401), isolamento cruzado entre utilizadores e
  devices com 404 sem fuga, e confirmacao de que o KV nao e alterado.
- MCP: tool listada, scope read, leitura de lista/key e `content_trust`.
- Unit: helper de truncagem UTF-8/cursor; dashboard `formatKvValue` e
  componente/painel sem acoes de escrita.
