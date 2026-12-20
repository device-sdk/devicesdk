# I10 (F7.6) - Secret environment variables and masking

## Objectivo

Permitir marcar cada variavel de ambiente de projecto como secreta (`secret`).
Depois de gravada, o valor de uma variavel secreta nunca pode ser devolvido em
claro por nenhum caminho de leitura (REST, dashboard, JSON da CLI vindo do
servidor, MCP, logs ou backups/exports). Os scripts de dispositivo continuam a
receber o valor real via `this.env.VARS`.

## Desenho

- **Schema**: migracao `0042_add_env_var_secret.sql` adiciona
  `secret INTEGER NOT NULL DEFAULT 0` a `project_env_vars`. Linhas existentes
  ficam com `secret = 0` e o `value` intacto (SQLite/D1 compativel).
- **Escrita**: `PUT /v1/projects/:projectId/env` aceita, alem de
  `vars: Record<string,string>`, a flag opcional `secret`:
  - `true`/`false` aplica-se a todas as vars do pedido;
  - `string[]` lista as chaves do pedido a marcar como secretas;
  - `Record<string, boolean>` define a flag por chave;
  - cada valor em `vars` pode tambem ser `{ value: string, secret?: boolean }`.
  Nas actualizacoes sem indicacao explicita, a flag `secret` existente e
  preservada; chaves novas sao nao-secretas por omissao. A resposta devolve
  `count`, `keys` e `secret_keys` (nunca valores).
- **Em repouso**: o valor de uma var secreta e cifrado com AES-256-GCM usando
  uma chave HKDF-SHA256 derivada de `apiTokenSecret` (`.api-token-secret`) com
  label de dominio `devicesdk:env-secret:v1`; `project_id:key` e usado como
  AAD, ligando o ciphertext a linha. O formato guardado e
  `enc:v1:<iv>:<tag>:<ct>`; valores nao-secretos e linhas pre-existentes ficam
  em claro. O snapshot SQLite dos backups/exportacoes nao contem o valor em
  claro, mas o backup inclui o `.api-token-secret` (material da chave), logo
  contem ciphertext **e** a chave que os decifra: tem de ser tratado como
  sensivel e cifrado em copias off-site. O restore e os devices continuam a
  conseguir recuperar o valor. A leitura no runtime
  (`DeviceSession.readEnvVars`) decifra apenas as linhas `secret = 1`; se uma
  linha falhar a decifragem, regista apenas o nome da chave e omite essa
  variavel sem derrubar as restantes.
- **Leitura/mascara**: `GET /v1/projects/:projectId/env` continua a devolver
  apenas `key`, `updated_at` e passa a incluir `secret`; nunca devolve `value`
  (nem para vars nao-secretas, mantendo o contrato actual). Dashboard mostra
  sempre um marcador mascarado e uma badge `secret`; nunca renderiza valores.
  MCP `devicesdk_env_set` aceita `secret?` opcional e `devicesdk_env_list`
  valida o campo `secret` no output schema. Logs nao registam corpos de env.
- **Testes**: e2e REST (escrita/upsert/flag, list sem valores, migracao de
  linhas existentes), runtime (device recebe valor real), MCP, backup (snapshot
  sem plaintext do secreto e restore acessivel), unidade para cifra/decifra,
  dashboard (componente mascara valores).
- **Fora de scope**: `packages/cli` (outro coordenador). A CLI actual continua a
  funcionar com o payload antigo; mostrar a flag `secret` e passa-la no `env
  set` exige alteracao posterior na CLI (reportada, nao feita aqui).
