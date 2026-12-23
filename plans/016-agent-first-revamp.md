# Plan 016: Revamp agent-first do DeviceSDK - MCP moderno, firmware robusto e capacidades

> **Plano de planeamento, nao de execucao.** Cada entrega (`F*.n`) e um PR
> pequeno. Nao executar varias em paralelo se tocarem nos mesmos ficheiros.
>
> **Estado de base:** `main` a 2026-12-11. A **F0**, a **F1.1** e a **F1.3**
> estao concluidas; a **F1.2** e a **F1.4** estao em curso.
>
> **Decisoes do dono (2026-12-11) ja aplicadas:** #246 merged; #229 dividido e
> fechado; sem compatibilidade legacy (tokens, firmware e clientes antigos podem
> partir); OAuth so com HTTPS, com token estatico e scopes; TLS no firmware com
> pin da CA aprovado (plano 008 alterado); Home Assistant adiado; breaking
> changes e reflash por USB aceites; **ESP32-C61-DevKitC-1 v2.0 (N8R2)** como
> placa de referencia para hardware-in-the-loop (HIL).

## 1. Resumo

O DeviceSDK ja tem a peca mais dificil do suporte a agentes: um servidor MCP
em `/mcp` dentro do proprio servidor, 15 tools, OAuth 2.1, indice FTS5 das docs
e um CLI que gera `AGENTS.md`/`.mcp.json`. O que falta e transformar isso num
produto agent-first coerente: tools que cobrem o ciclo completo (projeto,
device, script, estado, diagnostico, docs), erros acionaveis, um harness sem
hardware e firmware que nao obrigue a reflash por tudo.

A biblioteca ainda nao tem utilizadores, por isso o plano **nao preserva
compatibilidade**: tokens antigos podem ficar invalidos, firmware antigo pode
exigir reflash e clientes MCP v1 podem partir. Isso remove caminhos legacy,
releases de transicao, guias de migracao pesados e fallbacks, simplificando
scopes, tokens de device, handshake, migracoes e o MCP v2.

**Ordem de execucao:**

1. **F0 (concluida):** higiene, release train e os P0/P1 de seguranca e
   correcao extraidos do #229. Os PRs #246, #248 e #250-#269, #271 estao
   merged.
2. **F1 (em curso):** scopes de token, token por device com rotacao e OAuth
   sobre HTTPS. A F1.1 (scopes) e a F1.3 (handshake de capacidades) ja estao
   concluidas.
3. **F2 (2-3 semanas):** MCP v1 bem desenhado (26 tools, resources, prompts,
   `outputSchema`, docs por seccao). Nao saltar para a spec v2 antes disto.
4. **F3 (2-3 semanas):** ciclo do agente sem hardware (`devicesdk test`,
   simulacao, typecheck, erros observaveis, historico de estado, CLI `--json`).
5. **F4 (3-4 semanas, em paralelo com F5):** robustez e paridade de firmware,
   mais um ciclo automatizado de flash/monitor/teste (HIL) na placa de
   referencia ESP32-C61-DevKitC-1 v2.0.
6. **F5:** migracao para SDK v2/spec 2026-07-28, so depois de F2 estabilizar e
   sem fallback legacy.
7. **F6:** backup, OTA assinado e TLS com pin da CA (aprovado; a transicao por
   `ws://` durante uma release passa a ser opcional).
8. **F7:** capacidades de produto por valor/esforco.

## 2. Estado atual

### 2.1 Arquitetura em uma pagina

- Monorepo pnpm + Turbo. `apps/server` e Bun + Hono + Chanfana + Zod +
  `bun:sqlite`, um processo e uma porta (8080): REST `/v1/*`, WebSockets de
  device e watcher, dashboard, `/mcp`, OAuth, mDNS. `packages/core` tem tipos e
  a classe base; `packages/cli` corre em Node; `apps/dashboard` e Vue/Quasar;
  `apps/docs` e Astro/Nimbus.
- Firmware ESP32 (C/ESP-IDF) e Pico W/Pico 2 W (C++/pico-sdk + lwIP), ambos
  clientes WebSocket com JSON proprio.
- Scripts de utilizador correm **in-process** no servidor (`scriptHost.ts`), por
  desenho (e codigo do dono do servidor).

### 2.2 O que ja existe para agentes

| Peca | Estado | Referencia |
| --- | --- | --- |
| MCP stateless em `POST /mcp` | 15 tools, sem resources/prompts/instructions | `apps/server/src/mcp/` |
| OAuth 2.1 + PKCE + DCR | access token de conta, 30 dias, sem refresh | `apps/server/src/oauth/` |
| Scopes de token | `read`/`write`/`hardware`/`admin`, aplicados por rota | `e9d71b2`, `634e294` (F1.1) |
| Docs search | FTS5 `porter unicode61`, 1 linha por pagina | `scripts/build-docs-index.ts`, `mcp/docsSearch.ts` |
| CLI JSON | `--json` em whoami/deploy/logs/status/env; exit codes estaveis | `packages/cli/src/` |
| Bootstrap de agente | `init` gera `AGENTS.md`, `.cursor/rules`, `.mcp.json` | `packages/cli/src/commands/init.ts` |
| Descoberta web | `llms.txt`, `llms-full.txt`, espelhos `.md`, agent-skills | plano 002 (parcial) |
| Handshake de firmware | `protocol`, `capabilities` e `limits` negociados na ligacao (F1.3) | `runtime/deviceSession.ts`, `foundation/firmwareCapabilities.ts` |

### 2.3 Lacunas principais

- **Autorizacao:** a F1.1 (scopes) e a F1.3 (handshake de capacidades) estao
  concluidas; falta o token por device (F1.2) e o recorte de OAuth para HTTPS
  (F1.4).
- **MCP:** sem `outputSchema`/`structuredContent`, resources, prompts,
  instructions; erros sao JSON em texto; `upload_script`/`deploy_version`
  rebootam o device sem o dizer; faltam tools de CRUD, script atual, entidades,
  estado, batch, tail e diagnostico; paridade onewire/dht incompleta.
- **Ciclo do agente:** harness headless e `devicesdk test` na main; deploy faz
  typecheck; erros de load do script sao observaveis; o estado de entidades
  persiste, `devicesdk_simulate` corre num filho isolado e o CLI tem `--json`
  nos comandos existentes.
- **Firmware:** faltam robustez e paridade (secao 6): validacao de entrada,
  frames e ligacoes, telemetria, OTA assinado e TLS com pin da CA. Nenhuma
  entrega de firmware fecha sem checklist do dono.
- **Validacao:** sem harness hardware-in-the-loop; o ciclo automatizado de
  flash/monitor/teste e a F4.6.
- **Operacao:** sem actions/webhooks, sem alertas, sem `/metrics`, sem secrets
  mascarados. Backup/restore (F6.1) ja esta entregue.

### 2.4 Planos 001-015: destino neste plano

| Plano | Tema | Estado real | Destino |
| --- | --- | --- | --- |
| 001 | Home Assistant HACS | TODO; doc apresenta como instalavel | **Adiado** (decidido 2026-12-11); doc corrigida na F0.10 |
| 002 | Agent discoverability | DONE (phases 2-5); fase 1 rejeitada | **Absorvido** em F3.8 (concluido) |
| 003 | MCP empacotado | DONE | **Base** de F2; nao repetir |
| 004 | Drivers I2C | TODO | **Mantido** em F7.4 |
| 005 | Modbus RTU | TODO | **Adiado** sem data |
| 006 | OneWire/DHT | DONE, hardware pendente | **Absorvido** na validacao F4.5/F4.6; paridade MCP em F2.6 |
| 007 | Transporte MQTT | TODO | **Adiado** sem data (nao bloqueia agentes) |
| 008 | TLS por omissao | TODO; decisao antiga | **Absorvido e alterado** em F6.3; alteracao aprovada a 2026-12-11 |
| 009 | DNS-SD | TODO | **Adiado** sem data |
| 010 | OTA ESP32 | TODO | **Absorvido** em F6.2, com imagens assinadas |
| 011 | device-engine | DONE ([report](011-device-engine-convergence-spike-report.md)) | **Absorvido** em F3.1/F3.9 (primeiro passo, nao o refactor total) |
| 012 | KV inspector | TODO | **Mantido** em F7.3 |
| 013 | Multi-user | TODO | **Adiado** sem data |
| 014 | Estado de entidades | TODO | **Antecipado** para F3.5 |
| 015 | Web flasher | TODO | **Mantido** em F7.5 |

### 2.5 Estado das entregas (2026-12-11)

- **F0 concluida:** #246 e #248 merged; patches extraidos do #229 entregues nos
  PRs #250-#269 e #271. O #229 foi dividido e fechado com a lista de
  substitutos.
- **F1.1 concluida:** scopes `read`/`write`/`hardware`/`admin` com aplicacao
  central por rota e emissao de credenciais limitada a sessoes de dashboard; a
  UI de escolha de scopes no dashboard entrou em #272 (merged).
- **F1.3 concluida:** handshake de capacidades entregue em main; #273 foi
  fechado como superseded pela serie integrada.
- **F1.2 e F1.4 em curso:** token por device e OAuth apenas sobre HTTPS.
- **Abertos relevantes:** #259 (robustez do cliente Pico, draft) e #270 (version
  packages, so quando o dono pedir release).

## 3. Visao

Um agente deve conseguir, sem hardware e com um unico token:

1. Descobrir o servidor e autenticar-se com o menor scope necessario.
2. Ler docs da versao exata do servidor, por seccao, e obter instrucoes
   (`instructions`, prompts e resources) sem colar contexto gigante.
3. Criar projeto/device, escrever e validar um script, simular, fazer deploy,
   observar logs/estado e diagnosticar falhas, tudo por tools com erros
   acionaveis.
4. Pedir uma acao fisica perigosa de forma explicita (`confirm`/`dry_run`), com
   scopes e anotacoes a impedir acidentes.
5. Quando houver hardware, o ciclo HIL (F4.6) flasha, monitoriza e testa a
   placa de referencia sem passos manuais; o firmware reconecta, nao perde
   frames, reporta telemetria e aceita OTA assinado.

## 4. Fases e entregas

Regras: uma entrega = um PR; cada PR inclui changeset de todos os packages
tocados; firmware so entra em release agrupada (F4.5). Dependencias indicadas
por fase. Estados: DONE, IN PROGRESS, TODO, BLOCKED.

### F0. Higiene e P0 de seguranca (concluida)

| ID | Entrega | Estado | O que ficou | Esf. | Risco |
| --- | --- | --- | --- | --- | --- |
| F0.1 | Merge #246 | DONE | "chore: version packages" (server 0.5.3, fw-esp32 0.3.3, fw-pico 0.3.2), mantendo o prefixo; releases de firmware e docker dispararam | S | Medio (release train) |
| F0.2 | Corrigir #248 | DONE | pnpm/action-setup e changesets/action alinhados; checks deixam de "skipping" | S | Medio |
| F0.3 | Validacao do loopback MCP | DONE | Caminhos validados por segmentos; entradas hostis devolvem 400 sem efeitos sobre o projeto (#250) | S | Baixo |
| F0.4 | Limites de firmware | DONE | `display_update` sem overflow; PWM/GPIO com pinos validados nos dois firmwares; servidor rejeita pinos inexistentes (#252) | M | Baixo |
| F0.5 | Sessoes com hash | DONE | Tokens de sessao guardados com hash, nunca em claro; migracao forca re-login (#251) | M | Medio |
| F0.6 | OAuth seguro | DONE | Redirect URIs por esquema/host; consumo atomico do code; consentimento mostra o host (#254) | M | Medio |
| F0.7 | Isolamento de crash | DONE | Excecao assincrona de script nao mata o processo; erro atribuido ao device (#253) | M | Alto |
| F0.8 | Orfaos ao apagar | DONE | Apagar device/projeto/utilizador remove `device_logs`, `device_kv` e `device_usage` (#255) | M | Baixo |
| F0.9 | Infra e limpeza | DONE | Volume Docker, cache de docs no Turbo, `openapi.json` orfao removido, mensagem de repo corrigida (#262) | S | Baixo |
| F0.10 | Doc HA honesta | DONE | A doc deixa de apresentar a integracao como instalavel (#263) | S | Baixo |

### F1. Fundacoes de autorizacao (em curso)

Depende de F0.5/F0.6.

| ID | Entrega | Estado | O que | Criterios de aceitacao | Esf. | Risco |
| --- | --- | --- | --- | --- | --- | --- |
| F1.1 | Scopes de token | DONE | Coluna `scope` (`read`/`write`/`hardware`/`admin`); middleware por rota; token MCP por omissao `read+write`, sem hardware/admin; **sem caminho legacy** para tokens antigos (UI em #272, merged) | GET exige `read`; mutacoes `write`; `send_command`/OTA `hardware`; delete/tokens/backup `admin`; 403 com `code` e `hint`; tokens antigos ficam invalidos com erro claro | M | Alto (breaking) |
| F1.2 | Token por device | IN PROGRESS | Token por device (hardware), com rotacao e revogacao; sem release de transicao | Revogar corta a ligacao; o download roda o token; firmware antigo exige reflash | M | Medio |
| F1.3 | Handshake de capacidades | DONE | `device_connected` passa a `{protocol, capabilities, limits}`; servidor guarda a matriz; sem capacidades = conjunto conservador; firmware na mesma serie, entregue em main | Firmware novo anuncia capacidades; firmware antigo e rejeitado com erro de reflash; comando nao suportado falha com erro acionavel antes do timeout | M | Medio |
| F1.4 | OAuth so com HTTPS | IN PROGRESS | OAuth exige HTTPS; em LAN, token estatico com scope como caminho principal (certificado proprio, reverse proxy ou Tailscale) | OAuth so funciona com HTTPS; token estatico com scope autentica | M | Medio |

### F2. MCP melhorado em SDK v1 (concluida)

Depende de F1 (scopes). Nao migrar para v2 aqui.

> **Estado: DONE na main.** Catalogo real de 24 tools em
> `apps/server/src/mcp/catalog.ts` (com scope por tool), docs search/read por
> seccao, prompts `debug-device`/`deploy-script`/`onboard-device`, resources
> `devicesdk://projects|firmware|docs`, `confirm`/`dry_run` nas acoes fisicas e
> envelope de erro `{code,message,hint,docs,retryable,details}`. A mesma serie
> fechou a CLI `--json` (F3.7, comandos existentes) e a superficie WS2812
> (`pio_ws2812_*` via `COMMAND_TYPES`).

| ID | Entrega | O que | Ficheiros principais | Criterios de aceitacao | Esf. | Risco |
| --- | --- | --- | --- | --- | --- | --- |
| F2.1 | Instrucoes e erros | `instructions` no `McpServer`; envelope `{code,message,hint,docs,retryable,details}`; `isError` coerente | `mcp/mcpServer.ts`, `mcp/tools.ts` | `initialize` devolve instructions; 400/403/404/409/429/503/504 com hint e docs; testes por classe | S | Baixo |
| F2.2 | Contratos de tools | `outputSchema`/`structuredContent` e annotations (`readOnly`, `destructive`, `idempotent`, `openWorld`) em todas | `mcp/tools.ts`, tests | Cada tool tem schema de saida valido; clientes recebem structured + text; annotations corretas | M | Baixo |
| F2.3 | Controlo de acoes | Limite de pedidos por token; `confirm`/`dry_run` para hardware; `upload_script`/`deploy_version` dizem que rebootam | `mcp/route.ts`, `tools.ts`, `sendCommand.ts` | Sem `confirm`, `send_command` fisico devolve plano; `dry_run` nao chama device; excesso devolve 429 com `Retry-After` | M | Medio |
| F2.4 | Catalogo de 24 tools | CRUD, script atual, entidades, estado, batch, diagnostico, docs search/read (secao 5.1) | `mcp/tools.ts` (dividir em modulos), tests | Catalogo completo; sem duplicar logica REST; testes e2e por grupo | L | Medio |
| F2.5 | Docs por seccao | Chunk h2/h3 com heading/anchor; bm25 ponderado; `docs_read`; resources; log de queries sem resultado | `scripts/build-docs-index.ts`, `mcp/docsSearch.ts`, `mcp/tools.ts` | Query encontra a seccao certa; `docs_read(path,anchor)` devolve markdown; zero-result registado | M | Baixo |
| F2.6 | Paridade sensores | `onewire_*`/`dht_*` no enum MCP e na validacao REST, com gate de firmware | `endpoints/devices/sendCommand.ts`, `mcp/tools.ts`, `foundation/firmwareCapabilities.ts` | Comando aceite nos dois canais; firmware antigo -> erro de reflash; teste de contrato | S | Baixo |
| F2.7 | Resources e prompts | `devicesdk://docs/*`, resumo de projeto/device, prompts `debug-device`, `deploy-script`, `onboard-device` | `mcp/` | Cliente lista resources/prompts; conteudo nao inclui segredos | S | Baixo |

### F3. Ciclo do agente sem hardware (concluida)

F3.1-F3.8 estao na main, incluindo `devicesdk_simulate` (F3.3). F3.9 (spike do
device-engine) esta concluida - o relatorio esta em
[plans/011-device-engine-convergence-spike-report.md](011-device-engine-convergence-spike-report.md).
As fases 2-5 do plano 002 estao concluidas.

| ID | Entrega | O que | Ficheiros principais | Criterios de aceitacao | Esf. | Risco |
| --- | --- | --- | --- | --- | --- | --- |
| F3.1 | Harness headless | Extrair o minimo de `scriptHost` para modulo partilhado; `DEVICE`/`DEVICES`/`VARS` falsos; primeiro passo do plano 011 | `runtime/scriptHost.ts`, novo `packages/device-engine` ou modulo, tests | Carrega um script real, chama lifecycle e metodos, sem Bun API no modulo partilhado; teste no CI | M | Medio |
| F3.2 | `devicesdk test` | Correr um script contra harness, com entradas/saidas e exit codes | `packages/cli/src/commands/`, docs | `test` falha com codigo estavel se o script nao carrega ou lanca; `--json` | M | Baixo |
| F3.3 | Tool `simulate` | Simular comando/evento e devolver estado/logs sem device | `mcp/tools.ts`, harness | `simulate` nao toca em rede/hardware; resultado inclui logs e estado | M | Medio |
| F3.4 | Typecheck no deploy | Validar tipos no CI e no deploy (Bun.Transpiler so faz parse; acrescentar `tsc --noEmit` no fluxo que ja tem toolchain) | `foundation/scriptValidator.ts`, CLI build, CI | Type error falha antes do upload; mensagem com ficheiro/linha | M | Medio |
| F3.5 | Estado persistido (014) | Ultimo valor + historico + replay ao watcher + CLI `state` | runtime, migracao, `useDeviceStream.ts`, CLI | Reconectar recebe ultimo estado; REST/historico; dashboard mostra; retencao | L | Medio |
| F3.6 | Erros observaveis | Load/import/onMessage error vao para `device_logs` e estado do device | `deviceSession.ts`, `scriptHost.ts` | Erro aparece no dashboard/CLI e via MCP sem ler o journal | S | Baixo |
| F3.7 | CLI `--json` total | PARCIAL: `--json` em todos os comandos existentes (login/logout/init/dev/build/flash/inspect/logs/status/env/deploy) e erros JSON; `state`/`test` chegam com F3.2/F3.5 | `packages/cli/src/`, `output.ts`, `exitCodes.ts` | Matriz comando x `--json`; stdout sempre parseavel; exit codes documentados | M | Baixo |
| F3.8 | AGENTS/init e descoberta | DONE: `init` gera AGENTS.md com catalogo/scopes/`confirm`/prompts/resources e `opencode.json`; README, llms, plugin Claude Code, skills manifest e JSON-LD atualizados | `init.ts`, README, apps/docs, plugins/devicesdk | AGENTS.md gerado aponta `/mcp`; README tem seccao agentes; fase 1 continua rejeitada | M | Baixo |
| F3.9 | Spike device-engine (011) | **DONE** - [relatorio de convergencia](011-device-engine-convergence-spike-report.md), sem refactor de producao | `plans/011-device-engine-convergence-spike-report.md` | Inventario e STOP conditions respondidos | M | Baixo |

### F4. Robustez de firmware (3-4 semanas)

Depende de F1.3 (handshake). Releases agrupadas; nao fazer release por PR. F4.6
(hardware-in-the-loop) corre depois de F4.4 e usa a placa de referencia.

| ID | Entrega | O que | Ficheiros principais | Criterios de aceitacao | Esf. | Risco |
| --- | --- | --- | --- | --- | --- | --- |
| F4.1 | Robustez do cliente WebSocket | Hardening da ligacao, frames, watchdog e limites de entrada nos dois clientes | `firmware/pico/src/`, `firmware/pico/lib/lwip_ws/`, `firmware/esp32/main/` | Teste de frame 4 KB remontado; servidor morto detetado < 2 min; JSON profundo rejeitado; watchdog alimenta | L | Alto (hardware) |
| F4.2 | Lote B: paridade | `set_pin_config`, `configure_gpio_input_monitoring` enable:false, `i2c frequency`, validacao de pinos reservados/strapping, um ack em batch | `hal.c`, `websocket_handler.c`, `hal.cpp`, `commands/*` | Matriz de comandos 100% com resposta/erro nos dois; teste de contrato | L | Medio |
| F4.3 | Telemetria e diagnostico | heap, RSSI, uptime, reset reason, erros de fila; tool `diagnostics` | firmware, `mcp/tools.ts`, dashboard | Tool devolve telemetria real; valores plausiveis; sem PII | M | Medio |
| F4.4 | Testes do caminho real | Pico compila `websocket_handler.cpp`/main no teste; ESP32 mais host tests; budget de binario; Wokwi/QEMU so ESP32 | `firmware/pico/test/`, `firmware/esp32/test/`, workflows | Testes cobrem dispatch e ligacao; build falha se binario exceder budget; sem qemu no Pico | L | Medio |
| F4.5 | Release e checklist | Agrupar em poucas releases; separar changesets de firmware; checklist manual do dono, incluindo o ciclo HIL | `.changeset/`, workflows, `plans/006` | Uma release por lote; checklist assinada com HIL verde; server so sobe depois do firmware publicado | S | Baixo |
| F4.6 | Ciclo flash/monitor/teste (HIL) | Script automatizado: flash do binario, leitura do monitor serie, ligacao a um servidor de teste local e testes de protocolo; **placa de referencia ESP32-C61-DevKitC-1 v2.0 (N8R2)** | novo script de teste, `firmware/esp32/`, testes de protocolo | Um comando corre flash -> monitor -> liga ao servidor -> testes de protocolo, sem passos manuais | L | Alto (hardware) |

**Nota F4.6 (HIL).** Pre-requisitos: placa ligada por USB, ESP-IDF 5.5.1 ou
artefactos do CI, `esptool`. Desenho:
o script flasha a imagem, abre o monitor serie, arranca um servidor de teste
local e corre testes de protocolo, devolvendo exit code e log. O ciclo tem de
funcionar sem passos manuais e ser reproduzivel por qualquer executor com a
placa ligada.

### F5. Migracao MCP v2 / spec 2026-07-28 (2-3 semanas, paralelo com F4)

Depende de F2 (tools estaveis) e de um spike de compatibilidade. **Nao** iniciar
antes de F2.4 fechar.

| ID | Entrega | O que | Ficheiros principais | Criterios de aceitacao | Esf. | Risco |
| --- | --- | --- | --- | --- | --- | --- |
| F5.1 | Spike de stack | Testar `@modelcontextprotocol/server` 2.x + `@modelcontextprotocol/hono` 2.x + zod>=4.2 + Chanfana num branch; sem compromisso de fallback | branch descartavel, package.json | Relatorio: compila, tools funcionam, Chanfana nao parte; riscos de zod mapeados | M | Alto (zod em todo o server) |
| F5.2 | Um registo de tools | Migrar para `server/discover`, sem `initialize`/sessao, headers `Mcp-Method`/`Mcp-Name`, `_meta`, `ttlMs`/`cacheScope`, `resultType` | `mcp/` | Testes de conformidade da spec; clientes v1 deixam de ser suportados, sem fallback | L | Alto |
| F5.3 | CIMD e auth | CIMD preferido; RFC 9728/8707/9207; OAuth so com HTTPS (F1.4) | `oauth/`, docs | Discovery valida; resource/iss; sem DCR obrigatorio | M | Medio |
| F5.4 | Elicitation e extensoes | Elicitation como UX (nao controlo); Tasks/Skills over MCP opcionais | `mcp/` | Acoes fisicas continuam a exigir scope; elicitation nao e a unica barreira | M | Medio |

**Sem fallback legacy (superado pelo operador em 2026-12-20):** o texto
original dizia que clientes v1 podiam partir. O operador exigiu
retrocompatibilidade; a decisao em vigor esta em `plans/024-mcp-v2.md`:
dual-era por omissao (`MCP_LEGACY_CLIENTS=stateless`), com
`MCP_LEGACY_CLIENTS=reject` para um endpoint moderno estrito. Ha **um**
registo de tools para as duas eras. O spike F5.1 validou stack, Chanfana e
`@modelcontextprotocol/server` 2.x em Bun.

### F6. Backup + OTA + TLS (3-4 semanas)

Depende de F1.2 e F4.5. Ordem: backup -> OTA assinado -> TLS. O reflash USB unico
(F6.2) ja grava a chave publica de assinatura e o placeholder da CA; o TLS so e
ligado em F6.3.

| ID | Entrega | O que | Ficheiros principais | Criterios de aceitacao | Esf. | Risco |
| --- | --- | --- | --- | --- | --- | --- |
| F6.1 | Backup/export | Export/import de DB + scripts + CA; `VACUUM INTO`, nunca `cp` de SQLite | novo endpoint/CLI, docs | Restore em maquina limpa; CA incluida; checksum; teste | M | Medio |
| F6.2 | OTA ESP32 assinado | Particoes A/B + otadata; imagem Ed25519; chave publica no reflash; marca valido so depois do handshake | `firmware/esp32/`, `esp_ota_*`, `downloadFirmware.ts`, `010` | Imagem nao assinada rejeitada; power-cut no meio nao brick; rollback automatico; factory recuperavel por USB | L | Alto (brick) |
| F6.3 | TLS com pin da CA | Servidor gera CA + folha; firmware pina **CA**, nao a folha; SNI/hostname; folha rotavel; transicao `ws://` durante uma release **opcional** (aprovada a 2026-12-11) | `firmware/pico/src/ca_cert.h`, `ws_client.cpp`, ESP32, `008` | CA pin funciona apos rotar folha; `ws://` so com env explicito e pode ser dispensado; handshake seguro | L | Alto |
| F6.4 | Pico sem OTA | Documentar USB como unico caminho | docs, `010` | Sem promessa de OTA no Pico | S | Baixo |

**Estado:** F6.1 (backup/export) **DONE** - implementado em
`apps/server/src/backup` e `@devicesdk/core/backup`, com restore offline
(`bun run restore`), CLI `devicesdk backup create|list|download|verify` e docs
em `apps/docs/src/content/docs/cli/backup.md` e no guia de self-hosting. F6.2,
F6.3 e F6.4 continuam TODO.

### F7. Capacidades da app (continuo)

Depende de F1/F2 para scopes e tools.

| ID | Entrega | O que | Criterios de aceitacao | Esf. | Risco |
| --- | --- | --- | --- | --- | --- |
| F7.1 | Actions API / webhooks | `POST .../call/:method` + triggers HTTP, reutilizando guard de RPC | Metodo publico chamavel; webhook assinado; scope `write` | M | Medio |
| F7.2 | Alertas | Offline e erros de script, webhook/ntfy opcional | Alerta dispara uma vez; silenciado; sem telemetria | M | Medio |
| F7.3 | KV inspector (012) | REST list/delete + tab Storage | Lista/elimina com scope `write`; `__internal:` protegido | S | Baixo |
| F7.4 | Drivers I2C (004) | BME280, SHT3x, BH1750, ADS1115, INA219 | Driver + teste de bytes; receita; sem firmware novo | M | Baixo |
| F7.5 | Web flasher (015) | WebSerial ESP32 + UF2 Pico | Flash de browser; fallback CLI; secure context detetado | M | Medio |
| F7.6 | Secrets mascarados | Flag `secret` em env; nunca devolver valor | API/CLI/dashboard mascaram; logs nao vazam | S | Baixo |
| F7.7 | Prometheus `/metrics` | Exportar `device_usage` e estado | Formato valido; sem labels de user | S | Baixo |
| F7.8 | Rollback CLI | `devicesdk rollback` sobre deployVersion | Reutiliza API; exit codes | S | Baixo |

Adiados sem data: 005, 007, 009, 013, 001 (implementacao).

## 5. Seccao MCP

### 5.1 Catalogo de 26 tools

Scopes: R=`read`, W=`write`, H=`hardware`, A=`admin`. Annotations abreviadas:
RO, DEST, IDEM, OW (open world). Todas devolvem `structuredContent` + texto.

| # | Tool | Scope | Annotations | Entrada -> saida resumida |
| --- | --- | --- | --- | --- |
| 1 | `devicesdk_whoami` | R | RO, IDEM | vazio -> user, scopes, limits |
| 2 | `devicesdk_list_projects` | R | RO, IDEM | `projectId?`, page -> lista ou um projeto |
| 3 | `devicesdk_create_project` | W | IDEM | name/slug -> projeto |
| 4 | `devicesdk_update_project` | W | DEST se `action=delete` | slug, patch ou `action` -> projeto/removido |
| 5 | `devicesdk_list_devices` | R | RO, IDEM | project, `deviceId?` -> lista ou um device |
| 6 | `devicesdk_create_device` | W | IDEM | project, name, type -> device + instrucoes de flash |
| 7 | `devicesdk_update_device` | W | DEST se `action=delete` | device, patch/action -> device |
| 8 | `devicesdk_device_status` | R | RO, IDEM | device -> connected, firmware, capabilities, versao |
| 9 | `devicesdk_device_logs` | R | RO, IDEM | device, cursor/limit/level/tail -> logs |
| 10 | `devicesdk_metrics` | R | RO, IDEM | project/device, window -> buckets + totais |
| 11 | `devicesdk_list_versions` | R | RO, IDEM | device -> versoes, `is_current` |
| 12 | `devicesdk_get_script_version` | R | RO, IDEM | device, versionId -> codigo + metadata |
| 13 | `devicesdk_get_entities` | R | RO, IDEM | device -> declaracoes HA |
| 14 | `devicesdk_device_state` | R | RO, IDEM | device, entity?, since? -> ultimo/historico |
| 15 | `devicesdk_docs_search` | R | RO, IDEM | query, limit -> seccoes com path/anchor/snippet |
| 16 | `devicesdk_docs_read` | R | RO, IDEM | path, anchor? -> markdown da seccao |
| 17 | `devicesdk_env_list` | R | RO, IDEM | project -> chaves (sem valores) |
| 18 | `devicesdk_env_set` | W | IDEM | project, vars, `secret?` -> keys |
| 19 | `devicesdk_env_delete` | W | DEST, IDEM | project, key validada -> removido |
| 20 | `devicesdk_upload_script` | W | DEST (reboot), IDEM | device, script, entrypoint -> versao |
| 21 | `devicesdk_deploy_version` | W | DEST (reboot), IDEM | device, versionId -> deploy + reboot |
| 22 | `devicesdk_deploy_batch` | W | DEST, IDEM | project, versao, devices -> resultado parcial |
| 23 | `devicesdk_send_command` | H | DEST para reboot, OW | device, type, payload, `confirm`/`dry_run` -> resposta |
| 24 | `devicesdk_simulate` | W | IDEM, OW | device/script, evento -> logs + estado (sem device) |
| 25 | `devicesdk_device_token_rotate` | A | DEST, IDEM | device -> token mostrado uma vez |
| 26 | `devicesdk_diagnostics` | R | RO, IDEM | device -> heap, RSSI, uptime, reset reason, filas |

Regras: `send_command` sem `confirm` devolve plano; `upload_script`,
`deploy_version` e `deploy_batch` declaram o reboot em `annotations`;
`simulate` nunca toca em hardware.

### 5.2 Resources e prompts

- Resources: `devicesdk://docs/{path}` e `/index` (markdown e mapa),
  `devicesdk://projects/{slug}` e `.../devices/{slug}` (resumo, estado,
  firmware, entidades), `devicesdk://firmware/targets` (matriz suportada).
- Prompts: `debug-device` (logs + estado + docs), `deploy-script` (validar,
  simular, deploy), `onboard-device` (criar, flash, primeiro script).
- `instructions`: explicar scopes, que logs/KV sao **dados nao confiaveis**
  (prompt injection), que acoes fisicas exigem `confirm`, e onde ler docs.

### 5.3 Docs search: FTS5 vs embeddings

| Criterio | FTS5 por seccao (recomendado) | Embeddings |
| --- | --- | --- |
| Tamanho | Indice SQLite pequeno (docs ~250 KB) | Modelo + vetores, dezenas/centenas de MB |
| Offline/self-host | Zero rede, zero modelo | Modelo local ou API externa |
| Determinismo | Alto | Medio |
| Qualidade semantica | Boa com headings e bm25 | Melhor em linguagem natural |
| Custo de manutencao | Baixo | Alto (modelo, dimensao, reindex) |
| Politica | **Escolher FTS5** | Reavaliar se docs >10 MB ou multilingua |

Desenho: indexar por h2/h3 (`path`, `heading`, `anchor`, `level`, `content`,
`title`), bm25 com pesos title 10, heading 5, content 1; devolver seccoes
deduplicadas com snippet; `docs_read` por path/anchor; tabela de queries sem
resultado para orientar docs; **sem** embeddings nesta fase.

### 5.4 Auth, scopes e erros

- **LAN HTTP:** OAuth exige HTTPS; em LAN, o caminho principal e o **token
  estatico com scope** no header `Authorization` (certificado proprio, reverse
  proxy ou Tailscale para OAuth). Decidido em 2026-12-11 e a implementar em
  F1.4.
- **Scopes:** `read` (GET), `write` (scripts/env/devices), `hardware`
  (comandos fisicos), `admin` (delete, tokens, backup, OTA/TLS). Token MCP por
  omissao: `read+write`, nunca `hardware`/`admin`.
- **Confirmacao em tres niveis:** (1) scope no servidor; (2) annotations no
  cliente; (3) `confirm`/`dry_run` na tool. Elicitation so depois da v2 e como
  UX, nunca como controlo.
- **Erros acionaveis:** `{code, message, hint, docs, retryable, details}`;
  exemplos: `firmware_too_old` (reflash), `device_offline` (verificar a rede),
  `scope_denied` (criar token com scope), `rate_limited` (`Retry-After`),
  `invalid_slug` (usar `project_slug`, nao UUID).

### 5.5 SDK, CLI e descoberta para utilizadores finais

- **SDK:** ficar em v1 (`@modelcontextprotocol/sdk` 1.32.x, correcoes pelo
  menos ate 2027-01-27) enquanto F2 desenha as tools; `@hono/mcp` 0.4 continua
  v1. Migrar em F5, com um unico registo e **sem fallback legacy**.
- **CLI:** `--json` universal, exit codes estaveis, `devicesdk test`,
  `simulate`, `state`, `rollback`; `init` gera AGENTS.md com `/mcp`, scopes e
  `docs_search`.
- **Descoberta:** manter `llms.txt`, `llms-full.txt`, espelhos `.md`,
  `.well-known/agent-skills`; adicionar seccao README e link `alternate` no
  website (plano 002); skills para utilizadores finais (nao so para
  programadores do repo).

### 5.6 Fontes (consultadas em 2026-12-11)

- Spec 2026-07-28: https://modelcontextprotocol.io/specification/2026-07-28/changelog
- Versionagem: https://modelcontextprotocol.io/docs/2026-07-28/learn/versioning
- Seguranca de autorizacao: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations
- Tools: https://modelcontextprotocol.io/specification/2026-07-28/server/tools
- Elicitation: https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation
- Skills: https://modelcontextprotocol.io/extensions/skills/overview
- Tasks: https://modelcontextprotocol.io/extensions/tasks/overview
- SDK v2: https://registry.npmjs.org/@modelcontextprotocol/server e
  https://raw.githubusercontent.com/modelcontextprotocol/typescript-sdk/main/README.md
- Code mode: https://www.anthropic.com/engineering/code-execution-with-mcp e
  https://blog.cloudflare.com/code-mode/
- Clientes: https://code.claude.com/docs/en/mcp e https://opencode.ai/docs/mcp-servers

## 6. Seccao Firmware

### 6.1 Objetivos de robustez

Os objetivos abaixo sao entregues por lotes em F4 e F6, com checklist do dono.
Nao sao uma lista de defeitos: definem o contrato de robustez a atingir nos dois
clientes.

- **Validacao de entrada:** todos os comandos validam tipos, limites, offsets e
  buffers antes de escrever; pinos inexistentes ou reservados sao recusados.
- **Frames e ligacao:** frames fragmentados ou grandes sao remontados;
  profundidade de JSON e tamanho de mensagem sao limitados; ligacoes mortas sao
  detetadas e reconectadas; o handshake e validado.
- **Watchdog e concorrencia:** trabalho pesado fora de contexto de interrupcao;
  watchdog alimentado; callbacks de rede sem reentrancia perigosa.
- **Telemetria:** heap, RSSI, uptime, reset reason e erros de fila expostos por
  tool de diagnostico, sem PII.
- **Credenciais:** token por device com rotacao e revogacao (F1.2).
- **TLS:** pin da CA (nao da folha) e rotacao de folha sem reflash (F6.3).
- **OTA:** imagem assinada, particoes A/B, rollback automatico e recuperacao por
  USB (F6.2).

### 6.2 Paridade

| Comando | ESP32 | Pico | Nota |
| --- | --- | --- | --- |
| `set_pin_config` | nao | nao | declarado no core, timeout 5 s |
| `configure_gpio_input_monitoring` `enable:false` | sem resposta | sem resposta | F4.2 |
| `pio_ws2812_*` | nao | sim | so Pico |
| `i2c_configure` frequency | ignorada | aplicada | F4.2 |
| `i2c_batch_write` | N acks | 1 ack | unificar em 1 |
| onewire/dht | sim | sim | falta exposicao MCP/REST (F2.6) |

### 6.3 OTA e TLS: desenho e risco de brick

- **Particoes:** substituir `factory` unico por `ota_0`, `ota_1`, `otadata`; o
  primeiro flash e USB e grava a chave publica de assinatura.
- **Assinatura:** Ed25519 sobre a imagem inteira; servidor serve imagem + sig;
  device verifica antes de `esp_ota_set_boot_partition`. Chave privada so no
  CI/release, nunca no servidor do utilizador.
- **Marcar valido:** so depois de ligar ao servidor, receber `device_connected`
  e passar N segundos; caso contrario rollback para a particao anterior.
- **Anti-brick:** A/B + rollback; se o bootloader falhar, recuperacao por USB;
  nunca apagar `factory` sem ter a primeira imagem OTA validada.
- **TLS:** gerar CA local + folha; firmware pina a **CA** (nao a folha) num
  placeholder de 2048 bytes; rotacao de folha sem reflash. Alteracao ao plano
  008 aprovada a 2026-12-11; a transicao por `ws://` durante uma release passa
  a ser **opcional**, nao obrigatoria.
- **Divergencia (b):** OTA antes de TLS exige imagens assinadas e CA pinning no
  mesmo reflash USB unico; TLS ativa-se depois.

### 6.4 Testes, CI e targets

- ESP32: GoogleTest ja cobre o handler WebSocket e os buffers partilhados, mais
  pytest de protocolo.
- Pico: F4.4 acrescenta `websocket_handler.cpp` e `main.cpp` aos testes.
- Sem Wokwi/QEMU hoje; usar Wokwi/QEMU **so** para ESP32; Pico continua
  hardware/unit.
- Sem job de tamanho de binario; adicionar budget por target.
- Targets atuais: `esp32`, `esp32c3`, `esp32c61`, `pico-w`, `pico2-w`.
  `esp32c61` ja compila no CI; F4.6 pode usar esses artefactos ou ESP-IDF
  5.5.1 local. Candidatos: ESP32-S3, ESP32-C6 (depois de F4 estabilizar).
- Release: changeset de firmware -> GitHub Release -> servidor fetch da release
  pinada no boot; server e firmware em lockstep (bump de firmware bumpa
  server).

### 6.5 Checklist de validacao em hardware (dono)

1. Correr F4.6 na placa de referencia ESP32-C61-DevKitC-1 v2.0 (N8R2): flash,
   monitor serie, ligacao ao servidor e testes de protocolo.
2. Flash USB da release com OTA + CA pin (uma vez).
3. Ligar, ver `device_connected` com capabilities e telemetria.
4. Cortar a rede e voltar: reconexao < 2 min, sem reboot.
5. Enviar frame > 2 KB e `display_update` grande: sem perda.
6. `send_command` reboot e `set_pin_config`: resposta/erro, sem timeout.
7. OTA: atualizar, cortar energia a meio, confirmar rollback.
8. Rotar folha TLS sem reflash; correr 24 h e ver heap/RSSI/reset reason
   estaveis.

## 7. Seccao Capacidades da app

Prioridade por valor (A alto, M medio, B baixo) / esforco.

| Capacidade | Valor | Esforco | Fase | Nota |
| --- | --- | --- | --- | --- |
| Historico de estado | A | M | F3.5 | plano 014 antecipado |
| Typecheck + smoke no deploy | A | M | F3.4 | evita script invalido em producao |
| `devicesdk test` + simulate | A | M | F3.1-F3.3 | ciclo sem hardware |
| Scopes de token | A | M | F1.1 | base de tudo |
| Actions API / webhooks | A | M | F7.1 | desbloqueia HA `number` |
| Alertas offline/erros | A | M | F7.2 | sem telemetria |
| Erros de script observaveis | A | S | F3.6 | quick win |
| Backup/restore | A | M | F6.1 (DONE) | inclui CA |
| Scheduler com timezone | M | M | F7 | hoje UTC e so com device ligado |
| Crons por projeto | M | M | F7 | |
| Prometheus `/metrics` | M | S | F7.7 | quase gratis |
| KV inspector | M | S | F7.3 | plano 012 |
| Vista de frota + editor de codigo | M | S-M | F7 | CodeMirror 6 |
| Secrets mascarados | M | S | F7.6 | |
| DNS-SD | M | S-M | adiado | plano 009 |
| Rollback CLI | B | S | F7.8 | API ja existe |

## 8. PRs: historico

O #229 ("full-repo audit") foi dividido em PRs pequenos e fechado a 2026-12-11,
com comentario a listar os substitutos. A F0 foi entregue por #246, #248 e
#250-#269, #271; a F1.1 por `e9d71b2`, `634e294` e #272 (UI); a F1.3 pela serie
de capabilities em main. Abertos a 2026-12-11:

| PR | Tema | Fase | Nota |
| --- | --- | --- | --- |
| #259 | Robustez do cliente Pico | F4.1/F6.3 | draft; precisa de hardware |
| #270 | "chore: version packages" | release | so quando o dono pedir release |

O historico detalhado do #229 fica no registo do PR.

## 9. Riscos globais e regras de execucao

- **Memoria:** builds e testes pesados correm no CI ou um de cada vez, com
  limite de memoria. Nunca em paralelo entre executors.
- **SQLite:** backup com `VACUUM INTO`, nunca `cp`; WAL e
  `journal_size_limit=16777216`; migracoes testadas em copia.
- **Release train:** qualquer changeset de firmware bumpa o server (lockstep);
  agrupar fixes de firmware e nao abrir release por PR. Breaking changes
  (scopes, sessoes, token por device, TLS/OTA) sao aceites: nao ha compromisso
  de compatibilidade, releases de transicao nem guias de migracao pesados;
  basta um erro claro e reflash/re-login.
- **Prompt injection:** logs, KV, nomes de projeto/device e docs de utilizador
  sao **dados nao confiaveis**; tools nunca os interpretam como instrucoes.
  Nunca imprimir `.env`, tokens, chaves ou CA privada.
- **Hardware e PRs:** hardware e o gargalo; nenhuma entrega de firmware fecha
  sem checklist do dono e, quando aplicavel, HIL verde. Um PR por entrega,
  worktree proprio, changeset, lint antes do commit, sem push direto a `main`
  (o dono autoriza excecoes pontuais, caso a caso).

## 10. Conselho do advisor e divergencias

**Concordancia:** ordem seguranca -> MCP -> sem hardware -> firmware ->
TLS/OTA -> capacidades. Crash isolation e limpeza de orfaos sao P0. Scopes sao
base, sem eles annotations/confirm sao cosmeticos. MCP primeiro em v1, v2
depois (zod>=4.2 mexe em todo o server; `@hono/mcp` parado em v1). Em LAN http,
tokens estaticos com scope sao o caminho principal; OAuth so com HTTPS. Cerca
de 20-25 tools bem desenhadas, **sem** tool `execute`/code mode no servidor
(clientes ja fazem code mode). FTS5 por seccao, sem embeddings. Harness minimo
sobre `scriptHost`. Confirmacao em tres niveis. Logs/KV nao confiaveis. Pin da
CA, nao da folha. OTA antes de forcar TLS. Cortar/adiar 005, 007, 013, 009,
001. Antecipar 014. Fechar #229 so depois de extrair. Validacao em hardware e
o gargalo.

**Divergencias resolvidas (decisoes do dono, 2026-12-11):**

- **(a) Home Assistant (001):** **adiado**; a doc que o apresentava como
  instalavel foi corrigida (F0.10). Sem data para implementar.
- **(b) OTA antes de TLS:** aceite, com **imagens assinadas** (verificacao no
  device, chave publica gravada no reflash) e CA pinning no **mesmo** reflash
  USB; TLS ativa-se depois. A transicao por `ws://` numa release e opcional.
- **(c) F5 em paralelo com F4:** sim, desde que F2.4 esteja fechado e o spike
  F5.1 valide zod/Chanfana. Sem fallback legacy: um registo de tools e clientes
  v1 podem partir.
- **(d) Plano 008:** **alteracao aprovada** - "CA pinning + `ws://` opcional
  numa release" substitui "TLS exclusivo por omissao + pin do cert PEM".

## 11. Decisoes tomadas (2026-12-11) e pontos em aberto

| # | Decisao | Estado |
| --- | --- | --- |
| 1 | Merge do #246 | **Feito**: squash `8063404`, 12:51 UTC, prefixo `chore: version packages` |
| 2 | Estrategia #229 | **Dividir em PRs pequenos e fechar o antigo** com comentario a listar substitutos |
| 3 | Compatibilidade | **Nao preservar**: tokens antigos sem acesso total, firmware antigo exige reflash, clientes MCP v1 podem partir; sem releases de transicao nem guias de migracao pesados |
| 4 | OAuth em HTTP na LAN | **OAuth exige HTTPS**; em LAN, token estatico com scopes (F1.4) |
| 5 | Alterar plano 008 | **Aprovado**: TLS no firmware com pin da CA; transicao `ws://` numa release passa a opcional |
| 6 | Home Assistant | **Adiado**; a doc foi corrigida (F0.10) |
| 7 | Breaking changes, novo login e reflash por USB | **Aceites** |
| 8 | Hardware e HIL | **Placa de referencia ESP32-C61-DevKitC-1 v2.0 (N8R2)** para o ciclo flash/monitor/teste |
| 9 | Tool `execute`/code mode | **Nao** adicionar no servidor; clientes ja fazem code mode |

**Em aberto (nao bloqueia o plano):**

- **HIL:** depende de a placa de referencia estar disponivel.
- **A confirmar no HIL:** detalhes do arranque e da consola da placa de
  referencia que so se validam com hardware real.
- **Home Assistant (001)** e planos **005, 007, 009, 013:** adiados sem data.

## 12. F6 concluido e passos da release (2026-12-20)

### O que foi feito

- **P1a `dc98dcf`** (layouts de flash e base de firmware) e **P1b `bc673ac`**
  (trust store, NVS/budget) na main.
- **P2 `8c88d29`**: chaves ECDSA P-256 ativa/standby geradas no servidor,
  manifestos canonicos assinados, historico de trust, attestation GitHub
  (workflow de firmware em `refs/heads/main`), exportacao do standby em dois
  passos com prova de decifragem, backup encriptado obrigatorio quando ha
  chaves, MCP/CLI e vetores partilhados Node/mbedTLS.
- **P4 `01fac5c`**: TLS/WSS por omissao com CA auto-assinada fixada nos
  dispositivos; cadeia leaf+CA ativa; folha de 90 dias rotavel com
  `stop(true)` e fallback se o bind falhar; CLI `tls status|fingerprint` com
  TOFU da CA antes de pedidos autenticados; CA de operador substituivel;
  Pico com 2 slots de CA (com pin: operador+ativa; sem pin: ativa+standby);
  `ca_cert.cpp` unico; heap guard configuravel e degradado; `TLS_PINNED_CA_FILE`
  troca o slot do operador (devices instalados mantem a CA antiga ate reflash).
- **P3 `ddec3af`**: OTA assinada ponta a ponta no ESP32 8 MB: `ota_begin` por
  WS, HTTPS com CA fixada e `X-OTA-Nonce`, manifesto canonico/ECDSA validado
  antes da rede, SHA-256 em streaming, build/min_build/anti-downgrade, nonce em
  NVS antes de `set_boot`, `PENDING_VERIFY` + `ota_commit` -> `mark_valid` e
  piso, rollback por timer de 10 min desde o arranque, `ota_result` real,
  tentativas com TTL de 15 min/409 e rate limit; config em NVS para imagens OTA
  nao patchadas, marcador `DEVICESDK_UNPATCHED_IMG` so ESP32 (imagem antiga
  recusada com 400 `firmware_predates_config_marker`), `config_store` com
  rollback do hash; `CONFIG_ESP_MAIN_TASK_STACK_SIZE=5120` nos 3 targets;
  heap guard antes do HTTPS OTA; migracao `0041_ota_attempts.sql`; MCP/CLI
  `ota update|status`.
- Testes finais na main: server 924, CLI 362, core, gtest ESP 226/229, Pico
  199, pytest 90, tsc/biome, builds dos 3 targets + check-sdkconfig. C61 8 MB
  re-provada: OTA 1->2 em 13,3 s (commit/piso 2), assinatura/SHA/build menor e
  igual recusados, corte de rede com retoma, rollback forcado (600,65 s) e sem
  WS (600,66 s), config USB atualizada e OTA unpatched sem alterar NVS, CA
  errada recusada, soak 20m41s. Stack `app_main` C61: 2724 B livres de 5120.
  ESP32/C3 e Pico em hardware continuam por medir (ver abaixo).

### Passos da release

- O PR de release incrementa `firmware/BUILD_SEQ` automaticamente via
  `pnpm version-packages` (`scripts/bump-build-seq.mjs`); a versao tem de
  avancar para imagens novas.
- **Attestation:** so releases de firmware produzidas depois da P2 sao
  assinaveis; o workflow de firmware tem de correr em `refs/heads/main` (o
  signer verifica attestation desse ref). Releases antigas nao podem ser
  assinadas.
- **Nomes de assets novos:** `<target>-<size>-client.bin` (ex.:
  `esp32c61-8mb-client.bin`, `esp32-4mb-client.bin`) e
  `<target>-<size>-app.bin` para OTA, com sidecars `.json` e `SHA256SUMS`.
- **UF2 antigos do Pico** sem os dois slots de CA deixam de ser descarregaveis:
  400 `uf2_ca_slots` com mensagem acionavel; rebuild/redownload obrigatorio.
- **ESP32 sem o marcador** `DEVICESDK_UNPATCHED_IMG` e recusado no download
  (400 `firmware_predates_config_marker`); nao ha compatibilidade legacy.
- **4 MB sem OTA:** ESP32/C3 4 MB continuam apenas USB; OTA so no layout 8 MB
  com A/B.
- **WSS obrigatorio em producao:** `ws://` so com
  `CONFIG_DEVICESDK_ALLOW_PLAINTEXT`/`DEVICESDK_ALLOW_PLAINTEXT=1` explicito;
  dispositivos antigos precisam de reflash USB com a CA fixada.
- **Backups com chaves OTA/TLS exigem passphrase** (scrypt/AES-GCM); sem
  passphrase o backup falha com `passphrase_required`.
- **Runners self-hosted `mediabox-*`** tem de estar online para CI e release de
  firmware; sem eles os workflows de firmware ficam em fila.
- Migracao `0041_ota_attempts.sql`: bases de desenvolvimento com rascunhos
  antigos da 0041 devem ser recriadas; nao ha 0042.

### O que falta

- Pico em hardware com TLS/telemetria (sem placa/toolchain arm neste host;
  compile/CI apenas).
- ESP32 e ESP32-C3 em hardware: heap/stack/TLS/OTA por medir; limites Kconfig
  por validar.
- Corte de energia fisico a meio de escrita NVS/download (so corte de rede
  logico foi testado).
- Soak TLS longo (>20 min) e soak de OTA repetido.
- Mudanca de SSID em hardware (so token foi rodado; SSID coberto por gtest).
- Rotacao da chave OTA e da CA via `trust_update` (desenho existe; fluxo
  completo por exercitar).
- Rollout OTA por frota e recuperacao em massa.
- SSH pelo tunel (nao testado).
- Home Assistant (adiado).
- Restore num `DATA_DIR` de producao real (procedimento revisto/aprovacao).
- #270 congelado ate ordem do dono; nao fazer release sem autorizacao.
