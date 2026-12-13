# Plan 017: OTA assinado e TLS com CA fixada (desenho)

> **Desenho, nao implementacao.** Este documento fixa as decisoes tecnicas que
> faltam para executar a F6.2 (OTA) e a F6.3 (TLS) do plano 016. Nada aqui deve
> ser implementado sem aprovacao explicita.
>
> **Decisoes do dono ja tomadas (2026-12-11/13):** sem preocupacao de
> compatibilidade (breaking e reflash USB unico aceites); TLS com **CA fixada**
> no firmware, nao o certificado folha; `ws://` opcional durante uma release de
> transicao; OTA **assinado** com rollback; incrementos pequenos, cada um um PR.

## 1. Estado atual verificado (2026-12-13)

Firmware ESP32 (`firmware/esp32/`):

- `partitions.csv` unico para os 3 alvos: `nvs 0x9000/0x6000`,
  `phy_init 0xf000/0x1000`, `factory 0x10000/0x1F0000`. **Sem OTA.**
- CI (`.github/workflows/firmware-esp32.yml`) e `firmware/esp32/package.json`
  (`build:all`) geram `*-client.bin` com `esptool merge_bin --flash_size 4MB`
  (bootloader+partition table+app), artefactos `esp32`, `esp32c61`, `esp32c3`.
- Credenciais compiladas em `main/config.h` como placeholders ASCII de tamanho
  fixo; o servidor substitui SSID/pass/token/host/project/device em
  `apps/server/src/endpoints/devices/downloadFirmware.ts`, recalcula o
  checksum/SHA-256 da imagem (`foundation/esp32ImageChecksum.ts`) e **roda o
  token do device em cada download** (guarda so o hash; o token em claro nao
  existe no servidor).
- TLS: `wss://` so quando o host nao tem `:porta`, com
  `esp_crt_bundle_attach` (bundle publico, nao CA fixada). `esp_websocket_client`
  suporta `cert_pem`/`cert_len` (componente gerido, presente no build).
- ESP-IDF 5.5.1; `CONFIG_MBEDTLS_HAVE_TIME_DATE` tem `default n` no Kconfig do
  IDF, ou seja a validade das datas ja nao e verificada por omissao.
- Handshake: `device_connected` com `protocol`, `capabilities` (lista em
  `main/device_capabilities.c`), `limits` e `telemetry` (F1.3). Nao existe
  `build` nem capacidade `ota`.

Firmware Pico (`firmware/pico/`):

- `lib/lwip_ws/ws_client.cpp` usa `altcp_tls` + mbedTLS, hostname via
  `mbedtls_ssl_set_hostname`; `src/ca_cert.h` fixa a raiz publica **Google Trust
  Services R4**, nao uma CA do servidor. Nao tem OTA (e nao tera).
- `mbedtls_config.h` define `MBEDTLS_HAVE_TIME` mas **nao**
  `MBEDTLS_HAVE_TIME_DATE` → datas de certificado ja ignoradas.
- Placeholders de credenciais em `CMakeLists.txt` incluem `DEVICESDK_API_HOST`;
  nao existe placeholder de CA.

Servidor:

- Cache de firmwares em `DATA_DIR/firmwares` (`firmwareSync.ts`: pares
  familia/versao/asset das releases GitHub).
- F6.1 ja transporta no backup `.ota-signing-key` e `tls/*` quando existirem
  (`apps/server/src/backup/service.ts`), pelo que as chaves novas entram no
  backup sem mudar o formato.
- Nao existe `TLS_ENABLED` nem geracao de CA/folha.

## 2. Decisoes propostas

### D1. Configuracao do device passa a viver em NVS (primeiro arranque semeia)

O servidor nao tem o token em claro nem a password WiFi, por isso **nao pode**
patchar uma imagem por device para OTA. Decisao:

- A config (SSID, password, token, host, project, device, CA, chave publica
  OTA) e lida de NVS no arranque; se estiver vazia, o firmware semeia-a a partir
  dos placeholders compilados (que o flash USB ja patcheia hoje) e grava.
- As imagens OTA sao as **imagens de release nao patchadas**: uma assinatura e
  um cache por (alvo, versao), nunca por device.
- O OTA **nao roda o token**. O device continua a autenticar-se com o token que
  ja tem em NVS.
- Flash USB continua a patchear os placeholders (WiFi/token/host) e, no primeiro
  arranque, esse conteudo migra para NVS. Um factory reset da NVS obriga a
  reflash USB (documentado).

Custo: uma alteracao de firmware (leitura/escrita NVS + migracao) coberta pelo
mesmo reflash USB unico exigido pela mudanca de particoes.

### D2. Assinatura: ECDSA P-256/SHA-256 sobre a imagem da app

- Assinatura DER ECDSA-P256-SHA256 sobre os bytes completos da imagem da app
  (`devicesdk-client.bin`, incluindo o digest SHA-256 que o IDF lhe anexa), no
  maximo 72 bytes.
- Verificacao no device com mbedTLS (`mbedtls_pk_verify`), chave publica em PEM
  (~124 bytes) num placeholder proprio (mesmo mecanismo ASCII dos placeholders
  de WiFi), **tambem guardada em NVS** para que imagens OTA futuras (nao
  patchadas) continuem a verificar sem novo patch.
- Chave privada: gerada pelo **servidor** no primeiro arranque em
  `DATA_DIR/.ota-signing-key` (0600, PKCS#8 PEM). O servidor assina e cacheia
  `ota/<target>/<version>.sig`. Vai no backup F6.1, por isso um restore mantem a
  frota actualizavel. Rotacao = novo par + reflash USB (a chave publica esta na
  NVS, nao ha caminho de rotacao por OTA sem confiar na chave antiga).
- Alternativa rejeitada: chave so no CI. Impede servidores self-hosted de
  assinarem as suas proprias releases e obriga a uma chave de longa duracao num
  secret de CI, sem ganho de seguranca para o modelo (servidor = dono).
- Sem secure boot/eFuses (fora de ambito, decidido): a assinatura protege contra
  um servidor/MITM comprometido e contra imagens corrompidas, **nao** contra
  acesso fisico.

### D3. Artefactos: imagem de app separada da imagem USB

- CI passa a publicar, por alvo, `esp32-client-app.bin`, `esp32c3-client-app.bin`
  e `esp32c61-client-app.bin` (copia de `build/devicesdk-client.bin`) ao lado dos
  `*-client.bin` merged. `firmwareSync` ganha os novos assets; releases antigas
  ficam sem OTA ate a proxima release (aceite).
- O servidor so assina/cacheia a app image; o `downloadFirmware` USB continua a
  usar a merged e a patchá-la como hoje.

### D4. Anti-downgrade por build uint32

- `DEVICESDK_FIRMWARE_BUILD` (uint32, ex.: `YYYYMMDDnn` ou epoch) compilado no
  firmware e reportado no handshake; a release publica-o no asset manifest
  (junto da versao semver).
- O servidor recusa oferecer OTA com `build <=` o reportado pelo device; o
  device recusa por si o mesmo, usando o maior build aceite guardado em NVS.
- `min_build` no manifesto permite forcar um piso (ex.: corrigir um bug de
  seguranca) — o device recusa instalar abaixo, o servidor marca a release como
  minima.

### D5. Tabelas de particoes (4 MB e 8 MB, iguais nos 3 alvos)

4 MB (`partitions-4mb.csv`, baseline CI e de todas as releases):

| Particao | Tipo | Offset | Tamanho |
|---|---|---|---|
| nvs | data/nvs | 0x9000 | 0x6000 |
| otadata | data/ota | 0xF000 | 0x2000 |
| phy_init | data/phy | 0x11000 | 0x1000 |
| ota_0 | app/ota_0 | 0x20000 | 0x1E0000 |
| ota_1 | app/ota_1 | 0x200000 | 0x1E0000 |
| coredump | data/coredump | 0x3E0000 | 0x10000 |

8 MB (`partitions-8mb.csv`, para placas com mais flash, ex.: C61 N8R2):

| Particao | Tipo | Offset | Tamanho |
|---|---|---|---|
| nvs | data/nvs | 0x9000 | 0x6000 |
| otadata | data/ota | 0xF000 | 0x2000 |
| phy_init | data/phy | 0x11000 | 0x1000 |
| ota_0 | app/ota_0 | 0x20000 | 0x300000 |
| ota_1 | app/ota_1 | 0x320000 | 0x300000 |
| coredump | data/coredump | 0x620000 | 0x40000 |

- O layout nao depende do alvo (esp32/c3/c61); so o offset do bootloader muda
  (0x1000 no ESP32, 0x0 nos RISC-V) e o `merge_bin` ja o trata.
- CI valida que a app cabe no slot (`ota_0` menos 4 KB de margem) e falha o
  build caso contrario; o tamanho medido entra no release notes.
- `sdkconfig.defaults` passa a `CONFIG_PARTITION_TABLE_CUSTOM_FILENAME` com a
  tabela de 4 MB; a de 8 MB usa `sdkconfig.defaults.8mb`/`SDKCONFIG_DEFAULT`.
- Migracao: **um reflash USB** com a merged nova (bootloader+tabela+ota_0) e
  `otadata` apagada; `nvs` fica no mesmo offset e e preservada. E a unica
  operacao fisica; dai para a frente tudo e OTA.

### D6. TLS: CA do servidor fixada, folha rotavel, datas ignoradas

- O servidor gera no primeiro arranque, sem dependencias novas (WebCrypto +
  escritor DER minimo, como o responder mDNS): CA P-256 (10 anos) e folha P-256
  (90 dias, renovada quando faltarem <30 dias) em `DATA_DIR/tls/` (0600):
  `ca.pem`, `ca-key.pem`, `leaf.pem`, `leaf-key.pem`.
- A folha inclui SANs `DNS:<MDNS_HOSTNAME>.local`, `DNS:<host configurado>` e
  `IP:<cada endereco das interfaces no momento da emissao>`; se o IP da LAN
  mudar, o servidor reemite a folha (a CA nao muda e os devices nao precisam de
  reflash).
- Pinning: ESP32 usa `cert_pem`/`cert_len` do `esp_websocket_client` com a CA
  (placeholder de ~4 KB, `main/ca_cert.h`, patched no flash USB e persistida em
  NVS); Pico substitui o `ca_cert.h` da Google pela CA do servidor (patched no
  flash USB, porque nao ha OTA).
- `TLS_ENABLED=true` (default) serve **so** HTTPS/WSS no `PORT`; `false` serve
  so HTTP/WS. Durante uma release de transicao o firmware tenta `wss://` primeiro
  e so cai para `ws://` se compilado com `DEVICESDK_ALLOW_PLAINTEXT=1` (build de
  transicao); o heuristico actual "host com `:` = sem TLS" desaparece.
- Relogio: `CONFIG_MBEDTLS_HAVE_TIME_DATE=n` (default do IDF) no ESP32 e a
  ausencia de `MBEDTLS_HAVE_TIME_DATE` no Pico significam que a validade das
  datas **nao** e verificada; a confianca vem da CA fixada, nao da data. SNTP
  fica opcional, so para timestamps de logs/telemetria. Justificacao: uma LAN
  self-hosted pode nao ter Internet nem RTC, e rejeitar TLS por relogio errado
  seria pior do que ignorar `notBefore/notAfter` com uma CA fixada.
- CLI: TOFU em `~/.devicesdk/known_hosts.json` (fingerprint SHA-256 da CA),
  falha com instrucoes quando muda; `--insecure` explicito para o contorno.
- Reverse proxy: dois modos suportados e documentados: (a) TLS terminado no
  servidor (pin da CA do servidor); (b) TLS terminado no proxy (pin da CA do
  proxy; o servidor ve HTTP em loopback e o `TRUST_PROXY`/`SECURE_COOKIES` ja
  existentes aplicam-se). Docker monta `DATA_DIR`; as chaves nunca saem do
  volume.
- Backup: F6.1 ja inclui `.ota-signing-key` e `tls/*`; restaurar o arquivo
  mantem devices e CLI a confiar sem reflash.

## 3. Desenho OTA

### 3.1 Fluxo

1. O device liga-se por WSS e anuncia `capabilities` com `"ota"` e
   `firmware_build`.
2. O agente/utilizador pede a atualizacao (MCP `devicesdk_device_ota`, CLI
   `devicesdk ota <device>`, dashboard) com `confirm`.
3. O servidor escolhe a release mais recente do alvo (>= build actual e >=
   `min_build`), garante a assinatura em cache e envia
   `ota_begin {version, build, size, sha256, signature (base64), url, expires_at}`.
4. O device descarrega `url` por HTTPS com o token de device (mesma rota
   `/v1/projects/:p/devices/:d/ota/:build` com scope `device`), escreve na
   particao inativa com `esp_ota_begin/write/end`, calcula SHA-256 em streaming e
   compara com `sha256`.
5. Terminada a escrita, verifica a assinatura ECDSA sobre o ficheiro escrito
   (ler a particao por `esp_partition_mmap` e correr `mbedtls_pk_verify`, ou
   verificar o digest calculado — a assinatura e sobre o digest, por isso basta
   o digest em RAM).
6. `esp_ota_set_boot_partition` + `esp_ota_result {ok}` + reboot. Qualquer falha
   antes disto: `ota_result {ok:false, code}` e a particao antiga continua a
   bootar (nada foi comutado).
7. O novo firmware arranca em `PENDING_VERIFY` (rollback do IDF). Depois do
   handshake, o servidor responde `ota_commit`; o device chama
   `esp_ota_mark_app_valid_cancel_rollback()`.
8. Sem `ota_commit` em 60 s (ou 3 tentativas de ligacao falhadas), o device
   chama `esp_ota_mark_app_invalid_rollback_and_reboot()` e volta a imagem
   anterior.

### 3.2 Protocolo (mensagens novas)

| Direcao | Mensagem | Campos |
|---|---|---|
| device→server | `device_connected` | + `firmware_build` (uint32) e `ota` em `capabilities` |
| server→device | `ota_begin` | `version`, `build`, `size`, `sha256`, `signature`, `url`, `expires_at`, `min_build` |
| device→server | `ota_progress` | `received`, `total`, `percent` (<=1/s) |
| device→server | `ota_result` | `ok`, `code`, `version`, `build` |
| server→device | `ota_commit` | `build` |
| ambos | `ota_abort` | `reason` (servidor cancela; device descarta a particao inativa) |

- `code` de erro estavel: `download_failed`, `hash_mismatch`,
  `signature_invalid`, `flash_error`, `too_large`, `downgrade`, `aborted`.
- Limites: imagem <= slot; buffer de download 4 KB; `ota_progress` no maximo 1/s;
  o servidor recusa `ota_begin` se o device nao anunciar `ota`.

### 3.3 Servidor, scopes e superficies

- `GET /v1/projects/:p/devices/:d/ota/:build` (scope `device`): imagem assinada
  do alvo do device; 404 se nao existir release valida; `Content-Length`,
  `X-OTA-Signature`, `X-OTA-SHA256`.
- `POST /v1/projects/:p/devices/:d/ota` (scope `hardware` + `confirm`): dispara
  `ota_begin`; recusa sem capacidade `ota` (firmware antigo).
- `GET /v1/admin/ota/releases` / `POST /v1/admin/ota/sign` (scope `admin`):
  listar releases por alvo e (re)assinar/cachear.
- MCP: `devicesdk_device_ota` (hardware, `confirm`/`dry_run`) e
  `devicesdk_ota_releases` (read). CLI: `devicesdk ota <device> [--build N]`.
  Dashboard: botao "Atualizar firmware" com versao/build e barra de progresso
  via watch.
- Auditoria: uma linha por operacao (device, de→para, resultado).

### 3.4 Falhas e recuperacao

| Falha | Efeito | Recuperacao |
|---|---|---|
| Download interrompido / power-cut a escrever | particao inativa invalida; `esp_ota_end`/CRC falha | reboot normal para a particao activa; retry |
| Hash/assinatura invalida | escrita rejeitada | imagem antiga intacta; `ota_result` |
| Power-cut depois de `set_boot_partition`, antes do handshake | bootloader arranca `PENDING_VERIFY` | rollback automatico no reset (sem `mark_valid`) |
| Imagem nova nao liga a rede | `PENDING_VERIFY` expira e regressa | rollback automatico |
| Imagem nova liga mas falha o handshake | sem `ota_commit` → rollback | idem |
| Tabela de particoes errada (so no reflash USB) | nao boota | UART: `esptool` com BOOT+RESET, `erase_flash` + merged |
| NVS apagada | sem credenciais | reflash USB |

- Sem secure boot/eFuses: o UART (BOOT+RESET) recupera sempre qualquer brick de
  software; e o plano de ultimo recurso e esta documentado no runbook.
- OTA nunca escreve bootloader, tabela de particoes, NVS nem `otadata` fora do
  `set_boot_partition`; o risco de brick por OTA fica confinado a "voltar a
  imagem anterior".

## 4. Desenho TLS (detalhe por plataforma)

- **ESP32**: `main/ca_cert.h` com placeholder de 4 KB (PEM da CA + padding),
  `esp_websocket_client_config_t.cert_pem = ca_cert_pem` (NVS se existir),
  `transport = WEBSOCKET_TRANSPORT_OVER_SSL`; handshake so depois de obter IP.
  `CONFIG_MBEDTLS_HAVE_TIME_DATE=n` explicito em `sdkconfig.defaults`.
- **Pico**: `src/ca_cert.h` passa a placeholder patched no flash; mantem
  `altcp_tls` e `mbedtls_ssl_set_hostname`; sem OTA, a rotacao da CA exige USB.
- Patches: `downloadFirmware.ts` ganha `OLD_CA`/`OLD_OTA_PUBKEY` com os mesmos
  invariantes de tamanho; a CA e a chave publica sao geradas/patched a partir de
  `DATA_DIR/tls/ca.pem` e `DATA_DIR/.ota-signing-key.pub`; o checksum ESP e
  recalculado depois.
- `TLS_ENABLED` no servidor e `DEVICESDK_ALLOW_PLAINTEXT` no firmware sao
  independentes (o segundo so existe na release de transicao).
- Migracao: como a CA e a chave publica entram por placeholders, o mesmo reflash
  USB da D5 instala-as; devices antigos (`ws://`, bundle) deixam de ligar a um
  servidor `TLS_ENABLED=true`, como aprovado.

## 5. Fases (PRs pequenos) e criterios de aceitacao

| Fase | Entrega | Aceitacao | Testes |
|---|---|---|---|
| P1 | Particoes 4/8 MB + config em NVS + `firmware_build` no handshake | build dos 3 alvos; app cabe no slot; config sobrevive a reboot; migracao de placeholders | host: parser NVS/versao; placa: flash, connect, reboot |
| P2 | CI publica `*-app.bin`; `firmwareSync`/manifesto; chave OTA no servidor; assinatura+cache; endpoints admin | assinatura verifica no host (mbedTLS/Node); cache por alvo/versao; sem npm | server e2e com imagem sintetica |
| P3 | Cliente OTA ESP32 + protocolo + rollback + `ota_commit` | HIL atualiza C61 por LAN; assinatura má rejeitada; power-cut a >50% volta atras; imagem sem handshake faz rollback | HIL (placa C61) + host (parse/estado) |
| P4 | TLS no servidor (CA/folha, `TLS_ENABLED`) + pin ESP32 | folha nova sem reflash; CA errada rejeitada; `ws://` so com flag | host (handshake TLS, renovacao) + placa |
| P5 | Pin no Pico + runbook USB | CA patchada verificada; hostname/IP SAN | host + placa Pico |
| P6 | CLI TOFU + MCP/CLI/dashboard + docs | TOFU detecta mudanca; docs self-hosting completas | cli/mcp e2e |
| P7 | Endurecimento: rate limits, auditoria, size gate no CI, HIL noturno | CI falha se a app nao couber; HIL verde 3 noites | CI |

Cada fase inclui changeset e, nas fases de firmware, o checklist do dono para
hardware (flash, monitor, reconexao).

## 6. Riscos e plano de recuperacao

- **Brick de OTA**: mitigado por A/B + rollback + nunca tocar bootloader/NVS;
  recuperacao UART com `esptool` (BOOT+RESET) sempre disponivel.
- **Brick de particoes**: so no reflash USB, feito com backup previo da flash e
  recuperacao UART garantida antes da mudanca (procedimento do runbook).
- **Chave OTA perdida** (sem backup): devices actuais so aceitam novas imagens
  assinadas pela chave antiga; a solucao e reflash USB (novo par). O F6.1 ja
  inclui `.ota-signing-key` no backup.
- **CA comprometida**: nova CA + reflash USB (ESP32 e Pico). A folha roda sem
  tocar nos devices.
- **Espaco**: 4 MB tem slots de 1.875 MB; o gate de CI impede releases que nao
  caibam. Medir o binario antes de P1 e registar no plano se o slot tiver de
  crescer (ex.: mover coredump para fora).

## 7. Decisoes que precisam do utilizador

1. **Dono da chave OTA**: servidor (proposto, par em `DATA_DIR`) vs CI. Muda o
   modelo de confianca e o runbook de rotacao.
2. **Release de transicao**: manter `DEVICESDK_ALLOW_PLAINTEXT=1` numa release
   (proposto) ou cortar `ws://` imediatamente.
3. **TLS terminado no proxy**: suportar oficialmente (pin da CA do proxy) na
   mesma fase ou so documentar como "avancado".
4. **Tabela de 8 MB**: default para o C61 N8R2 (mais espaco para coredump) ou
   manter 4 MB em todas as releases e 8 MB so em builds locais.
5. **Assinatura**: confirmar ECDSA P-256 (proposto) em vez de Ed25519.
6. **Scope do disparo OTA**: `hardware` + `confirm` (proposto) vs `admin`.
