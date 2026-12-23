# Plan 017: OTA assinado e TLS com CA fixada (desenho)

> **Desenho, nao implementacao.** Este documento fixa as decisoes tecnicas da
> F6.2 (OTA) e da F6.3 (TLS) do plano 016. Nada aqui deve ser implementado sem
> aprovacao explicita.
>
> **Decisoes ja tomadas** (dono + revisao): sem compatibilidade legacy; TLS com
> **CA fixada** (nao o certificado folha); OTA **assinado** com rollback;
> `wss://` em producao e `ws://` so em desenvolvimento com flag explicita; OTA
> **apenas em placas com 8 MB de flash** (placas de 4 MB ficam no layout actual
> sem OTA); chave de assinatura **no servidor** (ficheiro 0600 em `DATA_DIR`, no
> backup cifrado); sem RTC/SNTP; sem POST de progresso; attestation do GitHub
> obrigatoria; um unico reflash USB da frota.
>
> **Modelo de ameaca da assinatura:** a chave privada vive no servidor, por isso
> um servidor comprometido consegue assinar codigo para a frota. A assinatura
> protege contra imagens corrompidas, imagens de outra origem e MITM, nao contra
> o servidor: aceitavel no modelo self-hosted de um dono, desde que o servidor
> so assine artefactos da release oficial verificada e que `DATA_DIR` e backups
> sejam material sensivel. Sem flash encryption nem secure boot (fora de
> ambito), token/password WiFi/coredump sao legiveis com acesso fisico.

## 1. Estado actual verificado

- ESP32 (`firmware/esp32/`): `partitions.csv` unico `nvs 0x9000/0x6000`,
  `phy_init 0xf000/0x1000`, `factory 0x10000/0x1F0000`, **sem OTA**. CI e
  `package.json` geram `*-client.bin` merged com `--flash_size 4MB`. Tamanhos da
  release v0.3.2 (merged): 1,13/1,20/1,23 MiB (esp32/c61/c3), 60-66% de 1,875
  MiB. A placa de referencia e o C61 DevKitC (8 MB); existem placas de 4 MB
  (ex.: ESP32-C3 Super Mini).
- Credenciais compiladas em `main/config.h` (placeholders ASCII); o servidor
  patcheia em `downloadFirmware.ts` e **roda o token em cada download** (so
  guarda o hash).
- TLS ESP32: `wss://` so com host sem `:porta`, via `esp_crt_bundle_attach`
  (bundle publico); `esp_websocket_client` expoe `cert_pem`/`cert_len`.
- TLS Pico: `altcp_tls` + mbedTLS, hostname verificado, CA fixa Google GTS R4 em
  `src/ca_cert.h`. `mbedtls_config.h` nao define `MBEDTLS_HAVE_TIME_DATE`.
- ESP-IDF 5.5.1; `CONFIG_MBEDTLS_HAVE_TIME_DATE` tem `default n` (datas nao
  verificadas).
- Heuristico actual de transporte, nos dois firmwares: host com `:porta` =>
  `ws://`; hostname sem porta => `wss://` na 443. `devicesdk dev` corre um
  servidor local em `127.0.0.1` sobre HTTP (sem TLS, sem device real). Uma LAN
  self-hosted cai hoje sempre em `ws://`.
- Handshake F1.3: `protocol`, `capabilities`, `limits`, `telemetry`; sem
  `build`, sem flash size, sem `ota`.

## 2. Decisoes do desenho

### D1. Configuracao do device em NVS, com ressemeadura explicita

- SSID, password, token, host, project, device e o **trust store** (D3c) vivem em
  NVS; se vazia, o firmware semeia a partir dos placeholders compilados (que o
  flash USB patcheia).
- Imagens OTA sao as imagens de release **nao patchadas**: uma assinatura e um
  cache por (alvo, tamanho de flash, versao), nunca por device. O OTA nao roda o
  token.
- **NVS nao ganha sempre:** um `merge_bin` gravado a partir de 0x0 escreve 0xFF
  sobre a NVS. Regra: o firmware guarda o hash SHA-256 do bloco de placeholders
  (`cfg_hash`); se o bloco compilado esta **patchado** e o hash difere do
  guardado, a NVS e resemeada (novo flash USB com token rodado). Se o bloco nao
  esta patchado (imagem OTA), nunca sobrepoe a NVS.
- Placeholders de CA/chave passam a um unico **TRUST_BLOCK** (D3c).

### D2. Assinatura: manifesto com `format`/`key_id`

- Formato v1 do manifesto:
  `{format:1, type:"ota_manifest", key_id, target, build, min_build, sha256, size}`,
  JSON canonico (chaves ordenadas, sem espacos, sem campos extra).
- `key_id` = primeiros 8 bytes (hex) de SHA-256 da chave publica em **SPKI DER**
  (nunca o indice do slot). `build` = `build_seq` (D3). `sha256`/`size` sao do
  ficheiro completo da app image (inclui o digest que o IDF anexa).
- O device verifica a assinatura ECDSA P-256/SHA-256 (**DER**, <=72 B) sobre os
  **bytes exactos** da string `manifest`, antes de qualquer parse; um manifesto
  que nao faca parse canonico e rejeitado. `type` separa dominios (manifest vs
  trust, D3c).
- Chaves: privada em `DATA_DIR/.ota-signing-key` (0600, PKCS#8), publica em
  `.ota-signing-key.pub`; ambas no backup cifrado (F6.1). `key_id` identifica a
  chave; 2 slots de chave publica no device (rotacao, D3c).
- Assinatura offline/CLI fica como capacidade futura; o servidor e o unico
  signatario agora.

### D3. `build_seq`: contador monotonico, nao data

- `esp_app_desc_t` nao tem `build` uint32. O build e um contador `build_seq`
  (uint32, **nao** `ota_seq`, que colide com o campo do `otadata` do IDF) na
  `version`: `MAJOR.MINOR.PATCH+SSSSSSSSSS` (10 digitos, ex.
  `0.4.0+0000000042`), dentro dos 32 bytes.
- `build_seq` vive em `firmware/BUILD_SEQ` (ficheiro versionado), incrementado
  automaticamente pelo PR de release (script raiz
  `scripts/bump-build-seq.mjs`); o CI falha se nao for maior que o da ultima
  tag `firmware-esp32@v*`. O servidor recusa assinar um salto > **+1000** face a
  release mais alta em cache. Nao se usa `secure_version` do IDF.
- O device le a descricao da imagem descarregada com
  `esp_ota_get_partition_description()` (API publica, sem procurar o magic),
  faz parse da `version` e compara com o build em execucao
  (`esp_ota_get_app_description()`), o piso em NVS e o manifesto. O `build` que
  vem no `ota_begin` **nao** e usado para decisoes.

### D3b. Anti-downgrade, piso e downgrade intencional

Antes de `esp_ota_set_boot_partition`:

1. assinatura sobre os bytes exactos do manifesto (D2);
2. `manifest.sha256`/`size` iguais ao ficheiro escrito;
3. `version` da imagem descarregada faz parse e o seu `build_seq` ==
   `manifest.build`;
4. `manifest.build > build_seq em execucao`, `>= piso NVS`,
   `>= manifest.min_build` (quando presente) e `target` igual ao alvo + variante
   de flash;
5. so depois `set_boot_partition`, com o nonce gravado em NVS (fluxo 4).

Piso em NVS: `piso = max(piso, build_seq em execucao)` **so** depois de
`mark_app_valid_cancel_rollback` (sem janela; o contador e monotonico).
Reflash merged apaga a NVS, logo o piso volta a 0 (acesso fisico e de
confianca); um flash **so-app** mantem NVS e piso. O piso nunca sobe num
arranque apos USB, so num commit de OTA. Downgrade intencional apenas por
*roll-forward* (recompilar codigo antigo com `build_seq` novo e assinar); nunca
existe flag de downgrade.

Testes host: 41->42 aceite; 42->42 e 42->41 rejeitados; piso so sobe apos
commit; dois sufixos com aspecto de data diferente nao alteram nada (nao ha
comparacao por data); parse rejeita `version` fora do formato.

**Limitacao actual conhecida e aceite:** uma imagem que arranca sem IP fica em
`PENDING_VERIFY` ate recuperacao manual (UART/USB); nao ha timeout absoluto
nesta fase. O rollback automatico cobre o caso em que o device obtem IP e falha
TLS/handshake (fluxo 8).

### D3c. Trust store declarativo (`trust_update`)

Estado de confianca declarativo com `trust_seq` monotonico, para rotacao de
chaves/CA **sem USB**:

- Documento `{format:1, type:"trust_update", key_id, trust_seq,
  ota_keys[1..2], cas[1..3]}` (DER base64) = **estado completo desejado**.
  Assinado por qualquer chave num slot actual do device; `type` separa-o do
  manifesto OTA.
- Invariantes: `trust_seq` > o da NVS; o signatario pertence ao conjunto novo; a
  CA da sessao TLS actual pertence ao conjunto novo; >=1 chave e >=1 CA; slots:
  SPKI DER 91 B (slot 96), CA DER <= 1536 B (`ca_too_large`).
- Anti-replay so por `trust_seq`. O servidor guarda o **historico** de
  documentos assinados e reenvia-os em ordem a partir do `trust_seq` reportado
  pelo device (devices offline apanham a rotacao).
- Atomicidade em NVS: dois blobs `trust_a`/`trust_b`
  `{magic, ver, trust_seq, n_keys, keys[2], n_cas, cas[3], crc32}`; escreve-se
  no de `trust_seq` mais baixo, `nvs_commit`, e so entao `trust_result`. O
  arranque usa o blob com CRC valido e `trust_seq` maior. Corte de energia fica
  coberto (o blob antigo continua valido).
- `ota_begin` usa uma chave que o device reporta (`ota_key_ids`) e a CA activa
  reportada (`ca_ids`).
- Bootstrap: sem TOFU no device; a ancora e o canal de download autenticado
  (dashboard/CLI com TOFU). O TRUST_BLOCK entra no `cfg_hash` (D1).
- Modo proxy: a CA fixada e a do operador (D5).
- Placas de 4 MB (sem OTA) tem na mesma o trust store e o handler
  `trust_update` **para a CA** (rotacao de CA sem USB).

### D4. Layouts por tamanho de flash: 4 MB factory, 8 MB OTA

**4 MB (sem OTA; layout actual, inalterado):**

| Particao | Tipo | Offset | Tamanho |
|---|---|---|---|
| nvs | data/nvs | 0x9000 | 0x6000 |
| phy_init | data/phy | 0xF000 | 0x1000 |
| factory | app/factory | 0x10000 | 0x1F0000 |

**8 MB (OTA; placa de referencia C61 DevKitC):**

| Particao | Tipo | Offset | Tamanho |
|---|---|---|---|
| nvs | data/nvs | 0x9000 | 0x8000 |
| otadata | data/ota | 0x11000 | 0x2000 |
| phy_init | data/phy | 0x13000 | 0x1000 |
| ota_0 | app/ota_0 | 0x20000 | 0x300000 |
| ota_1 | app/ota_1 | 0x320000 | 0x300000 |
| coredump | data/coredump | 0x620000 | 0x40000 |

- Dois ficheiros (`partitions-4mb-factory.csv`, `partitions-8mb-ota.csv`) mais
  fragmentos `sdkconfig` por tamanho: rollback (`APP_ROLLBACK_ENABLE=y`),
  `otadata` e coredump so existem no 8 MB.
- A **capacidade `ota`** e derivada em runtime:
  `esp_ota_get_next_update_partition() != NULL`. O handshake anuncia `ota`,
  `flash_size` e `build_seq`; o servidor recusa `ota_begin` sem `ota` ou com
  flash < 8 MB; CLI/MCP explicam (“placa sem OTA; use USB”).
- Gate de CI: app <= 90% do slot (v0.3.2 fica em 60-66%); medir por variante.
- 8 MB e o unico alvo com OTA; 4 MB mantem o layout factory e recebe apenas
  updates por USB. Tornar isso visivel no dashboard/CLI.

### D5. TLS: CA fixada (2-3 slots), `wss://` em producao

- Servidor gera CA P-256 (10 anos) e folha P-256 (90 dias, renovada com <30) em
  `DATA_DIR/tls/` (0600), sem dependencias novas (WebCrypto + DER minimo). 2-3
  slots de CA no device (D3c).
- SANs: `DNS:<MDNS_HOSTNAME>.local`, `DNS:<host configurado>`, e IPs das
  interfaces (sem loopback/Docker/bridges). **Pico:** so hostname/mDNS
  (nao se promete SAN de IP).
- Pinning: ESP32 usa `cert_pem`/`cert_len` com a CA activa (montada em RAM a
  partir do TRUST_BLOCK); remove `esp_crt_bundle_attach` e
  `CONFIG_MBEDTLS_CERTIFICATE_BUNDLE`; `skip_cert_common_name_check=false`.
  Pico substitui o `ca_cert.h` por um placeholder PEM com 2 CAs (sem
  `trust_update`; CA nova exige USB).
- `TLS_ENABLED=true` (default) serve so HTTPS/WSS; `false` (so desenvolvimento)
  serve HTTP/WS e exige `DEVICESDK_ALLOW_PLAINTEXT=1` no firmware. **Sem
  fallback automatico** de `wss` para `ws`; o heuristico `:porta` desaparece.
  `devicesdk dev` continua local em HTTP (sem device real); uma LAN de
  producao passa a `wss` na mesma porta.
- Relogio: datas ignoradas (`CONFIG_MBEDTLS_HAVE_TIME_DATE=n`; Pico sem
  `MBEDTLS_HAVE_TIME_DATE`), sem SNTP. Consequencia: **nao ha revogacao** de
  folha; a mitigacao real e rotacao de CA/credenciais (D3c).
- CLI TOFU em `~/.devicesdk/known_hosts.json` (fingerprint da CA), falha com
  instrucoes; `--insecure` explicito.
- Proxy TLS: modo avancado; CA do operador em `DATA_DIR/tls/proxy-ca.pem` ou
  `TLS_PINNED_CA_FILE`, usada no pin, no download OTA e no TOFU. Servidor ve
  HTTP em loopback (`TRUST_PROXY`/`SECURE_COOKIES`).
- Backup: `.ota-signing-key`/`tls/*` no arquivo; passphrase obrigatoria (ou
  aviso destacado) para servidores com OTA/TLS activos.

## 3. Fluxo OTA

1. Device liga por WSS e anuncia `capabilities` (`ota` se 8 MB),
   `flash_size`, `build_seq`, `trust_seq`, `ota_key_ids`, `ca_ids`.
2. Pedido (MCP/CLI/dashboard) com `confirm`; scope `hardware` instala a release
   assinada mais recente; `--build N`/roll-forward/assinatura exigem `admin`.
3. O servidor escolhe a release com `build > build_seq` do device e
   `>= min_build`, verifica que a chave reportada esta no historico, cria a
   tentativa com nonce e envia
   `ota_begin {version, build, size, sha256, signature, manifest, path, nonce}`.
   `path` e do servidor; nao ha URL absoluta.
4. O device grava o nonce em NVS **antes** do download, fecha o WS (heap; um OTA
   por device) e descarrega em **uma unica sessao HTTPS** para
   `https://<host configurado><path>` (ignora host do servidor), sem redirects,
   CA fixada, token de device no header e nonce em `X-OTA-Nonce`.
5. Sem POST de progresso (o C3 nao tem heap para duas sessoes TLS): o servidor
   conta os bytes servidos e mostra “em curso”; **cancelar = fechar o stream**;
   so ha `ota_result` no fim.
6. Escrita na particao inactiva + SHA-256 em streaming + D3/D3b.
7. `set_boot_partition` + reboot; em falha antes do reboot, reconecta e envia
   `ota_result`.
8. Novo firmware em `PENDING_VERIFY`: saude = TLS ok + `device_connected`
   aceite; o servidor responde `ota_commit` (com nonce), o device valida e faz
   `esp_ota_mark_app_valid_cancel_rollback`, e so entao grava o build/piso. O
   prazo e ~5 min **a partir do IP**, com retentativas (WiFi lento/servidor a
   reiniciar nao reverte imagem boa); falhas so contam quando IP **e** TLS
   falham.
9. Sem `ota_commit` no prazo, `esp_ota_mark_app_invalid_rollback_and_reboot()`.

## 4. Protocolo

| Direcao | Mensagem | Campos |
|---|---|---|
| device→server | `device_connected` | `build_seq`, `flash_size`, `ota`, `trust_seq`, `ota_key_ids[]`, `ca_ids[]` |
| server→device | `ota_begin` | `version`, `build`, `size`, `sha256`, `signature`, `manifest`, `path`, `nonce` |
| device→server | `ota_result` | `ok`, `code`, `version`, `build`, `nonce` |
| server→device | `ota_commit` | `build`, `nonce` |
| server→device | `trust_update` | `doc` (bytes exactos), `sig` |
| device→server | `trust_result` | `ok`, `code`, `trust_seq` |

- Codigos: OTA `download_failed`, `hash_mismatch`, `signature_invalid`,
  `manifest_mismatch`, `downgrade`, `target_mismatch`, `flash_error`,
  `too_large`, `not_supported`; trust `trust_seq_stale`, `trust_sig_invalid`,
  `trust_invariant`, `ca_too_large`, `nvs_error`.
- Sem `ota_progress`/`ota_abort` por WS (ver fluxo 5). Recusa de OTA em `ws://`,
  sem capacidade `ota`, ou flash < 8 MB.

## 5. Servidor, scopes e superficies

- `GET /v1/projects/:p/devices/:d/ota/:build` (scope `device`,
  `X-OTA-Nonce`): imagem do alvo+variante; 404/409 quando nao aplicavel.
- `POST /v1/projects/:p/devices/:d/ota` (scope `hardware` + `confirm`): instala
  a release mais recente (`build >` actual). `--build N`/roll-forward exigem
  `admin`.
- `GET /v1/admin/ota/releases`, `POST /v1/admin/ota/sign`,
  `POST /v1/admin/trust/rotate` (scope `admin`).
- Rate limit por device/IP, um OTA por device, auditoria (device, de->para,
  resultado, falhas de assinatura/trust).
- MCP: `devicesdk_device_ota` (`dry_run` por defeito, um device por chamada,
  sem rollout de frota) e `devicesdk_ota_releases`; rollout de frota fica para
  uma fase tardia. CLI `devicesdk ota <device> [--build N]`; dashboard com
  estado vindo dos bytes servidos pelo servidor.

## 6. Escrita da flash (merged vs so-app) e recuperacao

- **MERGED** (a partir de 0x0): bootloader, tabela a 0x8000, `ota_data_initial.bin`
  a 0x11000 (8 KB de 0xFF) e app a 0x20000. Apaga NVS/piso/otadata, arranca em
  `ota_0`; `ota_1`/coredump antigos ficam com dados antigos (credenciais
  legiveis com acesso fisico).
- **SO-APP** (dev/lab, preserva NVS e piso): `write-flash 0x20000 app.bin` +
  verify e **so depois** `write-flash 0x11000 ota_data_initial.bin` + verify
  (comandos separados; o esptool ordena por endereco). Nunca `idf.py app-flash`
  (o script recusa).
- `otadata` apagado nao fica em `PENDING_VERIFY`: o temporizador/`mark_invalid`
  so armam nesse estado explicito. Um flash USB com slot em
  `PENDING_VERIFY`/`ABORTED`/`INVALID` exige repor o `otadata`. O piso so sobe
  num commit de OTA, nunca num arranque apos USB.
- Sidecar `<artefacto>.json` `{target, flash_size,
  layout: factory-4mb|ota-8mb, app_offset, table_sha256}`; antes de escrever:
  `esptool flash-id` e leitura da tabela do device (read-flash 0x8000 0xC00);
  recusa alvo diferente, artefacto maior que a flash detectada, so-app com
  tabela diferente, ou merged de outro layout sem `--change-layout`.
- Mudar layout 4<->8 MB: backup, `erase-flash` completo, merged novo, verify;
  nunca merged sem erase.
- Recuperacao: modo download da ROM (BOOT+RESET; em placas sem botao, BOOT/GPIO
  ao ligar o cabo); `otadata` corrompido => repor `ota_data_initial`; `ota_0`
  invalido => fluxo so-app; resto => `erase-flash`+merged ou restore do backup.
- Alteracoes: no `esp32dev` (FLASH_SIZE do `flash-id`; `erase-app` deriva
  offsets da tabela do device; flash exige sidecar; comandos novos
  `flash-merged [--change-layout]`, `flash-app`, `reset-otadata`, `ota-state`).

## 7. CI e artefactos

- Matriz alvo x tamanho: `esp32-4mb`, `esp32c3-4mb`, `esp32c61-8mb` (e
  opcionalmente `esp32c61-4mb`).
- Assets: `<target>-<size>-client.bin` (merged), sidecar `.json`,
  `<target>-8mb-app.bin` (so 8 MB) e `SHA256SUMS`. Nomes novos sao breaking
  (mesmo PR, notas de release).
- Gate de tamanho por slot (90%) e contagem de releases a partir da matriz.
- Servidor: `firmwareSync`/`downloadFirmware` escolhem a variante pelo
  `flash_size` e recalculam o checksum no `app_offset` do sidecar.
- `firmware/BUILD_SEQ` validado (regex `^\\d+\\.\\d+\\.\\d+\\+\\d{10}$` no
  servidor, P2); attestation de build do GitHub obrigatoria para assinar.

## 8. Fases e criterios de aceitacao

Ordem: **P1a -> P1b -> P2 -> P4 -> P3 -> P5 -> P6 -> P7**.

| Fase | Entrega | Aceitacao | Testes |
|---|---|---|---|
| P1a | `partitions-4mb-factory.csv` + `partitions-8mb-ota.csv`, sdkconfig por tamanho, sidecar/flash guardado no `esp32dev`, placeholders TRUST_BLOCK/CA (inactivos), guards `ROLLBACK_ENABLE=y` (8 MB), `ANTI_ROLLBACK=n`, `SECURE_*=n`, WDT panic | build da matriz; app <=90% do slot; script de CI verifica configs; C61 arranca e reverte imagem invalida; 4 MB fica factory | host + placa (C61 e uma 4 MB) |
| P1b | Config em NVS + `cfg_hash` + `build_seq` na `version` + serializacao do trust store (A/B + CRC + seed) + ids no handshake | token novo apos USB usado; imagem OTA nao mexe na NVS; `version` casa o formato; handshake reporta build/flash/trust ids; imagem nao patchada flashada por USB entra em estado “configuracao ausente” sem panic/reboot-loop | host (seed, regex, CRC, A/B) + placa (2 tokens, merged nao patchada) |
| P2 | Artefactos por tamanho + sidecar + SHA256SUMS + attestation; manifesto `format`/`key_id`; standby frio; historico de `trust_update`; vectores canonicos Node<->mbedTLS | assinatura/manifesto verificam no host; attestation e digest adulterados rejeitados; standby cifrado e apagado de `DATA_DIR`; vectores batem byte a byte | server e2e + cross-vectors |
| P4 | CA activa+standby, folha, cadeia cross-signed, PEM multi-CA no ESP32 e Pico | folha nova sem reflash; CA errada rejeitada; sem fallback ws; spike na placa: mbedTLS aceita multi-CA e cross-sign (senao a janela passa a “remover C1 so com todos ack”) | host (TLS/SAN) + placa |
| P3 | Handler `trust_update` (invariantes, A/B, envio sequencial), cliente OTA (D3/D3b, nonce, commit pos-IP), rollback, um OTA por device | HIL C61: ciclo A->B->C; device offline apanha 2 rotacoes; corte de energia no `nvs_commit` x50 fica consistente; manifesto/hash/version adulterados rejeitados; power-cut a >50% volta atras; WiFi/servidor em baixo 3 min nao reverte; cancelar fecha o stream | HIL C61 |
| P5 | Pico: placeholder com 2 CAs, hostname/mDNS | CA patchada verificada; GTS R4 removida | host + placa |
| P6 | CLI TOFU, MCP, dashboard, docs, `dev` em HTTP por flag | TOFU detecta mudanca; docs completas | cli/mcp e2e |
| P7 | Rate limits, auditoria, rollout de frota (fase tardia), canario antes da frota, HIL nocturno | HIL verde 3 noites | CI |

**Reflash unico da frota:** na release que contem **P1a+P1b+P2+P4+P3** (trust
store A/B, TRUST_BLOCK patchado, handler `trust_update`, TLS+CA, cliente OTA),
com o C61 (8 MB) como canario. Placas de 4 MB nunca recebem OTA; o reflash USB
delas e o ultimo. A partir dai, tudo por OTA (incluindo rotacoes de chave/CA).

## 9. Riscos, medicoes e recuperacao

- Brick de OTA: A/B + rollback + nunca tocar bootloader/NVS; UART sempre
  recuperavel (sem secure boot).
- Brick de particoes: so no reflash USB; backup previo (material sensivel 0600)
  e recuperacao UART garantida.
- Chave OTA perdida: assinar com a standby (fora de `DATA_DIR`); sem standby,
  reflash USB. Chave activa comprometida: rotacao imediata (`trust_update`);
  devices ja comprometidos exigem USB.
- CA comprometida: nova CA via `trust_update` (2-3 slots); Pico exige USB.
- Memoria/DoS: WS fechado no download, uma sessao TLS, um OTA por device, rate
  limit, imagem <= slot.
- Espaco: 8 MB com slots de 3 MiB; app v0.3.2 ~1,2 MiB (40%); gate de 90%.

### 9.1 Riscos por verificar (investigacao)

- `esp_websocket_client`/esp-tls com **varias CAs e cross-sign** (multi-CA PEM,
  cadeia cruzada) no IDF 5.5.1.
- Atomicidade da NVS (A/B cobre, mas validar no hardware).
- Comportamento do IDF 5.5.1 em: `mark_app_valid` com `otadata` vazio,
  fallback com ambas as entradas invalidas, `merge_bin` a preencher 0xFF.
  Validar no C61 **antes da P1a**.
- Tamanho do bootloader com rollback nos 3 alvos.
- mbedTLS do Pico (P-256, multi-CA) e remocao da raiz GTS R4.
- `devicesdk dev`/LAN em `ws://` e modo proxy.

## 10. PENDENTES do documento

1. Validar na C61, antes da P1a, os comportamentos do IDF listados em 9.1
   (`otadata` vazio, ambas as entradas invalidas, `merge_bin` 0xFF).
2. Spike de multi-CA/cross-sign no mbedTLS do ESP32 e do Pico; sem ele a janela
   de rotacao passa a “remover C1 so com todos os devices ack”.
3. Operacao do standby frio: onde guardar o ficheiro cifrado das chaves
   (fora deste repo, com passphrase) e quem tem acesso.
4. Definir a fase do rollout de frota (P7) e a janela de observacao do canario.
5. Confirmar se `devicesdk dev` precisa de suportar device real por `wss` ou se
   fica so simulacao local.
6. Orcamento da NVS de 4 MB com o trust store A/B: dois blobs (2 chaves SPKI +
   3 CAs) podem chegar a ~10 KB; com `nvs 0x6000` e apertado. Decidir entre CA
   P-256 real (~400 B, mantendo o layout) ou aumentar a NVS da variante de
   4 MB (o “layout inalterado” da D4 deixa de ser verdade).
7. Esclarecer que o trust store de uma placa de 4 MB (sem OTA) precisa na mesma
   dos slots de chave OTA para verificar a assinatura do `trust_update` (a
   assinatura e feita por uma chave OTA, nao pela CA).
8. `target` do manifesto passa a `<chip>-<tamanho>` (ex.: `esp32c61-8mb`) e a
   comparacao da D3b usa esse valor exacto.
9. Corrigir a regex da `version` em §7 para `^\d+\.\d+\.\d+\+\d{10}$`
   (uma so barra invertida no documento; o `\\d` era duplicacao de escape).
10. Confirmar no IDF 5.5.1 que `esp_ota_get_next_update_partition()` devolve
    `NULL` no layout so-factory (4 MB), que e o que faz a capability `ota`
    desaparecer.
11. Garantir que a ressemeadura por `cfg_hash` (D1) **nunca baixa** o
    `trust_seq` guardado: semear chaves/CA sim, mas o seq so avanca.
