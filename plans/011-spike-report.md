# Spike 011: convergencia do motor de devices (`device-engine`)

> Relatorio de spike descartavel. Nao altera `apps/server/src/runtime` na main.
> Branch de prototipo: `spike/device-engine` (base: `feat/agent-simulate-tool`,
> porque o harness ainda nao esta na main). Sem PR nem merge.

## 1. Veredicto

**Viavel, com convergencia parcial ja provada.** O motor partilhado cabe em
`packages/core/src/engine` (export `@devicesdk/core/engine`), sem dependencias
novas, e o harness atual corre sobre ele com os **108 testes existentes a
passar**. Um teste de paridade corre o mesmo cenario contra o server real
(`DeviceSession` + WebSocket + SQLite) e contra o motor, e compara logs,
comandos, KV, estado e definicoes de cron: **igual**. O caminho para eliminar o
workerd do `devicesdk dev` esta aberto, mas a substituicao do `dev` e a fase
mais cara e deve vir depois do harness/test.

**Recomendacao:** fazer as fases 1-3 agora (motor + server como consumidor +
harness/test/simulate), adiar a fase 4 (`dev` sem workerd) para depois de o
contrato estabilizar, e abandonar apenas a ideia de um pacote npm separado no
curto prazo. O objetivo principal do dono (agentes com `simulate`/`test`
fiaveis) ganha imediatamente; o server em producao mantem-se estavel porque a
fase 2 e feita com adaptadores e testes de paridade antes de trocar o motor.

## 2. Inventario do contrato de execucao

`apps/server/src/runtime` tem ~3,272 linhas de producao (sem testes). Contrato
que o motor tem de reproduzir, com evidencia:

| Comportamento | Onde esta hoje | Portavel? |
| --- | --- | --- |
| Import do bundle por `import()` com caminho versionado | `scriptHost.ts:74` | Sim (Node/Bun); o adaptador decide o specifier |
| Env `DEVICE`/`DEVICES`/`VARS`, classe instanciada com `(ctx, env)` | `scriptHost.ts:85-96` | Sim |
| Metodos publicos RPC, lifecycle bloqueado, so o proprio prototype | `scriptHost.ts:124-136`, `rpcConstants.ts:6-16` | Sim |
| Profundidade RPC `MAX_CALL_DEPTH=3` | `rpcConstants.ts:18`, `devicesBridge.ts:32` | Sim (mas ver divergencia D1) |
| Dispatch FIFO por device | `deviceSession.ts:589-600` | Sim (cadeia de promises) |
| Captura de `console.*` por contexto async (ALS) | `consoleCapture.ts:20-44` | Sim; `node:async_hooks` existe em Node e Bun |
| Comandos: id UUID, validacao, capability gate, max 100 pendentes, timeout 5 s | `deviceSender.ts:172-206`, `deviceSession.ts:95-96,670-684` | Sim (validacao ja em `core/validation.ts`) |
| Erros de handler: log + continuar, `last_error`/logs | `deviceSession.ts:589-600`, F3.6 no server | Parcial: o motor chama o sink; persistencia e do adaptador |
| Crons UTC 5 campos, ligados a conexao, slots perdidos saltados | `cronParser.ts:112-142`, `deviceSession.ts:1031-1213` | Sim (parser/dispatch puros) |
| Estado de cron persistido em `device_kv` (`__internal:`) | `cronDispatch.ts:13-14`, `deviceKv.ts:5` | Sim com port de storage |
| `emitState` -> watchers; estado de hardware derivado de mensagens | `deviceSession.ts:995-1002`, `logStore.ts:55-100` | Estado de script e port; mapeamento de hardware e server-specific |
| KV do device: chaves reservadas, 128 chars, 64 KiB | `deviceKv.ts:4-48`, `consts.ts:48-49` | Sim (regras puras) |
| Logs: truncar, retention, broadcast, backfill | `logStore.ts:107-185` | Parcial: persistencia/limites sao do adaptador |
| Handshake de firmware, capability matrix, socket unico | `deviceSession.ts:197-400,746-767` | Nao e motor: e transporte/sessao do server |
| Crash isolation (#253): wrappers de timers + `uncaughtException` | `crashIsolation.ts:179-319` | Parcial: wrappers sao JS puro; atribuicao ALS depende do runtime |
| SQLite (`bun:sqlite`) e `Database` | type-only em `deviceHub`, `deviceSession`, `devicesBridge`, `logStore`, `deviceKv` | Nao: vira port de storage |
| WebSocket Bun/Hono (`RuntimeSocket`) | `types.ts:44-48` | Nao: vira port de transporte |
| Logger, usage metrics, blob store | `foundation/logger`, `usageMetrics`, `storage/fsBlobStore` | Nao: ports de logger/sink/loader |

**Puro (portavel):** parser/dispatch de cron, regras de KV, validadores,
superficie do script/RPC, FIFO, captura de console, id/validacao/timeout de
comandos, scheduler de crons. **Dependente do host:** socket, SQLite, logger,
metricas, blob store, handshake, watchers, crash isolation e relogio.

## 3. Interface proposta (ports/adapters)

O prototipo implementa estas portas em `packages/core/src/engine/ports.ts`:

- `Transport.send(command, expectsResponse)` + `DeviceEngine.receive(response)`:
  o motor e dono do `pendingCommands`, ids e timeout; o transporte so escreve
  frames. Server: `ws.send` em `handleDeviceMessage`; harness: transporte falso;
  CLI dev: WS ao simulador web.
- `Storage` (get/put/delete + internal): server `device_kv`/SQLite, harness
  memoria, CLI dev memoria/JSON efemero.
- `Clock` (`now`, `schedule`, `setNow` opcional): server tempo real + timer;
  harness relogio falso com `tick`.
- `Logger` e `Sink` (`log`, `state`, `error`): server journald/logs/watchers;
  harness arrays; CLI dev consola/UI.
- `Loader`/`loadEntrypoint` e `Bridge`: server `import(pathToFileURL)` + lookup
  SQLite; harness specifier/namespace + registry; CLI dev mapa de devices.
- `capabilities`: lista do handshake no server; lista configuravel no harness.

O motor **nao** implementa handshake, socket unico, watchers, backfill, usage
metrics nem retencao de logs: ficam nos adaptadores do server. Isto e essencial
para nao mover comportamento de producao sem testes.

## 4. Onde deve viver

**`packages/core/src/engine`, export `@devicesdk/core/engine`.** O prototipo ja
o faz.

- `packages/core` tem `"dependencies": {}` e ja e publicado no npm; adicionar
  ~1,600 linhas puras nao introduz dependencias de runtime.
- Licenca: `packages/core`, `apps/server`, CLI e raiz sao **AGPL-3.0-only**
  (`packages/core/package.json:6`, `apps/server/package.json:36`, `LICENSE`).
  Mover codigo do server para o core publicado e compativel; nao ha conflito
  MIT. O owner deve confirmar que aceita publicar o motor sob AGPL (o repo ja
  o e; o copyleft de rede continua a aplicar-se).
- Node vs Bun: `AsyncLocalStorage` funciona em Node 22+ e Bun 1.3.14 (testado:
  timers, promises, microtasks e `uncaughtException` transportam o store). Em
  Bun, `unhandledRejection` **perde** o store; em Node conserva-o. Por isso os
  wrappers de timers da crash isolation continuam necessarios e o adaptador de
  crash isolation tem de ser testado por runtime.
- `engines: node >=22` ja existe na raiz; a CLI nao declara `engines`. Com
  storage em memoria para `dev`, nao e preciso subir o minimo de Node.
- Bundle: o pacote `workerd` instala um binario nativo por plataforma de
  ~113-122 MB (observado no store) alem de ~4.7 MB de JS. O motor acrescenta
  dezenas de KB ao core, que a CLI ja instala. Remover workerd e o maior ganho
  de download/instalacao.

Um pacote `packages/device-engine` separado so se justificar mais tarde (versao
propria ou dependencias proprias). Hoje duplicaria release/changeset sem
beneficio.

## 5. `devicesdk dev` sem workerd

**Sim, o simulador web pode falar com o motor in-process.** O protocolo da UI
(`apps/simulation/src/composables/useDeviceConnection.ts`) e apenas:
`ws://host/ws/<deviceId>`, a UI envia `device_connected`, recebe comandos e
responde no mesmo socket; os assets sao servidos por HTTP e `/api/devices` lista
os devices. A CLI ja tem `ws` como dependencia. Um servidor HTTP+WS Node na CLI
serve os assets, encaminha comandos para `Transport` e entrega respostas a
`engine.receive`, com VARS de `.dev.vars`.

**Ganha-se:** uma unica semantica (validacao, capabilities, timeouts, KV,
console, `persistLog`/`emitState`, FIFO, RPC entre devices), startup mais
rapido, sem binario workerd, e o `dev` fica testavel com o mesmo motor do
`test`/`simulate`.

**Perde-se:** o isolamento de processo do workerd (um loop sincrono no script
congela a CLI; pode manter-se um processo filho opcional), o storage DO
(efemero, aceitavel) e os testes e2e atuais do `dev` baseados em workerd, que
tem de ser reescritos. O `onMessage` do simulador hoje nao e FIFO
(`deviceBridge.ts:129-157`), nao valida capabilities nem argumentos, e
`setGpioState` espera ack enquanto o server e fire-and-forget
(`localDeviceSender.ts:101-106` vs `deviceSender.ts:212-226`). Tudo isso
desaparece com o motor.

## 6. Prototipo e resultado

Branch `spike/device-engine`:

- `packages/core/src/engine/`: `ports`, `console` (ALS), `cron` (parser +
  `resolveDueCrons`), `kv` (regras + `MemoryKv`), `script` (env/RPC/loader),
  `sender` (DEVICE com validacao/capabilities/timeout), `engine` (sessao,
  FIFO, crons, KV, estado), `memory` (adaptadores de teste), `index`.
  ~1,750 linhas, das quais ~1,576 de motor puro.
- `packages/core/src/harness/harness.ts`: 641 -> 356 linhas; passou a ser uma
  fachada de teste sobre o motor. `harness/cron.ts` e `harness/kv.ts` passaram a
  re-exportar o motor (fim da copia).
- `packages/core/package.json`: export `./engine`.
- `apps/server/tests/e2e/engine-parity.test.ts`: cenario unico contra o server
  real e contra o motor; mais um teste que prova a divergencia de profundidade
  RPC.
- Nada em `apps/server/src/runtime` foi alterado.

Verificacao executada:

- core: **108/108** testes, typecheck sem erros.
- CLI: **322/322** testes.
- server (amostra relevante): **33/33** (`mcp-simulate`, `runtime-cron`,
  `runtime-device`).
- paridade: **2/2**; comandos, logs, KV, estado e expressoes de cron iguais.

Divergencias descobertas no codigo (nao todas exercitadas pelo teste):

- **D1, profundidade RPC:** o server liga o metodo ao objeto cru
  (`scriptHost.ts:144-153`, `val.bind(t)`), pelo que `this.env` dentro do metodo
  e o env de depth 0 e o contador nunca avanca; um ciclo nao termina. O motor
  liga ao proxy (`engine/script.ts:147-155`). O teste de paridade prova
  profundidades `[0]` no server e `[0,1,2]` no motor.
- **D2, comando fire-and-forget:** server faz `setGpioState` sem esperar ack
  (`deviceSender.ts:187-226`); a CLI espera (`localDeviceSender.ts:101-106`),
  tal como varios `configure`/`write`.
- **D3, validacao/capabilities:** a CLI nao valida payloads nem capabilities
  (`localDeviceSender.ts:47-95`); server e harness validam.
- **D4, timeout:** mensagem da CLI diferente (`localDeviceSender.ts:83`) da do
  server/harness (`deviceSession.ts:680`).
- **D5, estado e logs:** `persistLog`/`emitState` sao no-op na CLI
  (`localDeviceSender.ts:306-312`); o server persiste/emite e o harness regista.
- **D6, FIFO:** `onMessage` da CLI nao serializa (`deviceBridge.ts:129-157`).
- **D7, handshake:** a CLI nao valida protocolo/capabilities nem substitui
  socket (`deviceBridge.ts:136-139,173-203`).
- **D8, RPC entre devices:** a CLI expoe `DEVICES: {}` (`deviceBridge.ts:189`).
- **D9, cron:** existem hoje tres implementacoes (server, harness, CLI matcher
  `simulator/cron.ts:1-15`); o motor reduz a uma.
- **D10, KV da CLI:** storage DO em memoria, sem chaves reservadas/limites
  (`deviceBridge.ts:175-181` vs `deviceKv.ts:20-48`).
- **D11, paridade nao coberta:** estado derivado de hardware
  (`logStore.ts:55-100`), retencao/truncagem de logs, usage metrics, handshake,
  single-socket e preservacao de `nextFireAt` no reconnect
  (`deviceSession.ts:1031-1099`). Sao responsabilidade dos adaptadores.

## 7. Esforco por fases

| Fase | Entrega | Esforco | Risco |
| --- | --- | --- | --- |
| 1 | Extrair puros para `core/engine`: cron, KV, script/RPC, console, sender, FIFO; server continua a usar o seu codigo | M (3-5 PRs, 1-2 semanas) | Baixo |
| 2 | `DeviceSession` sobre o motor com adaptadores SQLite/WS/logger; testes de paridade no CI; corrigir D1 com regressao | M (1-2 semanas) | Medio |
| 3 | Harness/`test`/`simulate` sobre o motor (prototipo feito); contract tests no CI | S/M (dias) | Baixo |
| 4 | `dev` Node WS + UI, remover workerd e `simulator/` antigo; e2e novo | L (2-3 semanas) | Medio |
| 5 | Crash isolation por runtime, benchmarks, limpeza | S | Baixo |

Cada fase e um PR pequeno e independente. A fase 4 e a unica que muda a
experiencia do `dev`; pode ficar atras de flag e ser decidida depois.

## 8. Riscos e STOP conditions

Riscos principais: mover demasiado comportamento para o motor (handshake,
watchers, retencao) e mudar producao sem paridade; a correcao de D1 altera o
comportamento de ciclos (passa a falhar em vez de nao terminar) e precisa de
teste; a crash isolation depende de detalhes do Bun; o duplo patch de console em
processos que misturam server e motor (o adaptador deve instalar uma unica
camada e o harness nao ecoar); e a fase 4 perder isolamento de processo.

STOP conditions do plano 011 (respeitadas): nao editar `apps/`/`packages/` em
producao no spike (prototipo em branch); se o `import()` de bundles nao
funcionar em Node (funciona); se o spike passar ~2 dias (nao passou); se o plano
007 estiver a mexer em `runtime/` ao mesmo tempo (nao estava).

## 9. Perguntas para o owner

1. Aceitar o motor publicado sob AGPL em `@devicesdk/core/engine`?
2. `devicesdk dev` mantem o protocolo WS atual da UI? (O prototipo mostra que
   sim; muda apenas quem esta do outro lado.)
3. Aceitar que o script do `dev` corre no processo da CLI (com opcao futura de
   processo filho), perdendo o isolamento do workerd?
4. Prioridade: convergencia do harness/test primeiro (recomendado) ou `dev`
   sem workerd primeiro?

## 10. Proximos passos concretos

1. Revisao deste relatorio e decisao sobre as fases 1-3.
2. Abrir PR 1: mover cron/KV/script/RPC/console/sender para `core/engine` sem
   tocar no server, com os testes atuais do core/CLI.
3. Abrir PR 2: adaptar `DeviceSession` ao motor e ligar o teste de paridade no
   CI; corrigir D1 com teste dedicado.
4. Abrir PR 3: harness sobre o motor (base ja prototipada) e garantir
   `simulate`/`test`.
5. So depois decidir a fase 4 (remover workerd) com um plano e e2e proprios.
