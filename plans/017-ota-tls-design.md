# Plan 017: OTA assinado e TLS com CA fixada (desenho)

> **Desenho, nao implementacao.** Este documento fixa as decisoes tecnicas que
> faltam para executar a F6.2 (OTA) e a F6.3 (TLS) do plano 016. Nada aqui deve
> ser implementado sem aprovacao explicita.
>
> **Decisoes do dono ja tomadas:** sem compatibilidade legacy (breaking e
> reflash USB unico aceites); TLS com **CA fixada** no firmware, nao o
> certificado folha; OTA **assinado** com rollback; incrementos pequenos, cada
> um um PR.
>
> **Modelo de ameaca da assinatura (explicito):** a chave privada vive no
> servidor. A assinatura protege contra imagens corrompidas, imagens de outra
> origem e um atacante na rede (MITM), **nao** contra o servidor: um servidor
> comprometido consegue assinar codigo para a frota. Isso e aceitavel no modelo
> self-hosted de um unico dono, desde que (a) o servidor so aceite artefactos da
> release oficial verificada do GitHub, e (b) o `DATA_DIR` (e o seu backup) seja
> tratado como material sensivel.

## 1. Estado atual verificado

Firmware ESP32 (`firmware/esp32/`):

- `partitions.csv` unico para os 3 alvos: `nvs 0x9000/0x6000`,
  `phy_init 0xf000/0x1000`, `factory 0x10000/0x1F0000`. **Sem OTA.**
- CI (`.github/workflows/firmware-esp32.yml`) e `firmware/esp32/package.json`
  (`build:all`) geram `*-client.bin` com `esptool merge_bin --flash_size 4MB`
  (bootloader+tabela+app). Tamanhos medidos da release v0.3.2 (merged):
  esp32 1,18 MB, esp32c61 1,26 MB, esp32c3 1,29 MB.
- Credenciais compiladas em `main/config.h` como placeholders ASCII de tamanho
  fixo; o servidor substitui SSID/pass/token/host/project/device em
  `apps/server/src/endpoints/devices/downloadFirmware.ts`, recalcula o
  checksum/SHA-256 da imagem e **roda o token em cada download** (guarda so o
  hash). Um reflash USB com o token novo tem de substituir o token em NVS.
- TLS: `wss://` so quando o host nao tem `:porta`, com
  `esp_crt_bundle_attach` (bundle publico, nao CA fixada). `esp_websocket_client`
  expoe `cert_pem`/`cert_len`.
- ESP-IDF 5.5.1; `CONFIG_MBEDTLS_HAVE_TIME_DATE` tem `default n` (datas de
  certificado nao verificadas por omissao).
- Handshake F1.3: `protocol`, `capabilities` (`main/device_capabilities.c`),
  `limits`, `telemetry`. Nao existe `build` nem capacidade `ota`.
- Nao existe configuracao em NVS: tudo vem dos placeholders compilados.

Firmware Pico (`firmware/pico/`):

- `lib/lwip_ws/ws_client.cpp` usa `altcp_tls` + mbedTLS e verifica o hostname;
  `src/ca_cert.h` fixa a raiz publica Google Trust Services R4, nao a CA do
  servidor. Sem OTA (e nao tera).
- `mbedtls_config.h` define `MBEDTLS_HAVE_TIME` mas nao
  `MBEDTLS_HAVE_TIME_DATE` (datas ja ignoradas).
- Placeholders em `CMakeLists.txt` incluem `DEVICESDK_API_HOST`; nao ha
  placeholder de CA nem de chave publica OTA.

Servidor:

- Cache de firmwares em `DATA_DIR/firmwares` (`firmwareSync.ts`: familia,
  versao, assets das releases GitHub).
- F6.1 ja transporta no backup `.ota-signing-key` e `tls/*` quando existirem.
- Nao existe `TLS_ENABLED`, geracao de CA/folha, nem assinatura.

## 2. Decisoes propostas

### D1. Configuracao do device em NVS, com regra de ressemeadura explicita

O servidor nao tem o token em claro nem a password WiFi, por isso **nao pode**
patchar uma imagem por device para OTA. Decisao:

- SSID, password, token, host, project, device, CA (DER) e chave publica OTA
  sao lidos de NVS no arranque; se NVS estiver vazia, o firmware semeia a partir
  dos placeholders compilados (que o flash USB ja patcheia).
- As imagens OTA sao as **imagens de release nao patchadas**: uma assinatura e
  um cache por (alvo, versao), nunca por device. O OTA **nao roda o token**.
- **NVS nao ganha sempre.** Um `merge_bin` gravado a partir de 0x0 escreve
  0xFF sobre a zona da NVS (o binario merged tem gaps preenchidos com 0xFF),
  portanto um reflash USB **apaga** a NVS e tem de voltar a semear. Regra:
  - O firmware guarda em NVS o hash SHA-256 do bloco de placeholders compilado
    (`cfg_hash`).
  - No arranque: se o bloco compilado **esta patchado** (nao e o conjunto de
    placeholders conhecido) e o seu hash difere do `cfg_hash` guardado, a NVS e
    **ressemeada** a partir dele (acontece apos um flash USB com token/host
    novos).
  - Se o bloco compilado **nao esta patchado** (imagem de uma release OTA),
    nunca sobrepoe a NVS: os placeholders sao ignorados como marcadores.
- Sem esta regra, o primeiro boot pos-USB com token rodado continuaria a usar o
  token antigo em NVS e o device nao ligava.

### D2. Assinatura: ECDSA P-256 sobre o manifesto, imagem ligada por SHA-256

- O artefacto assinado e um **manifesto canonico**
  `{target, build, min_build, sha256, size}` (JSON estavel, sem campos extra),
  assinado com ECDSA P-256/SHA-256 em **DER** (formato nativo do mbedTLS, no
  maximo 72 bytes).
- `sha256`/`size` sao do **ficheiro completo da app image** (incluindo o digest
  SHA-256 que o IDF lhe anexa). O device calcula esse SHA-256 em streaming
  durante a escrita.
- A chave publica (SPKI PEM P-256, ~178 bytes) vive num placeholder proprio
  (~256 bytes com padding), e **tambem** em NVS (DER) para as imagens OTA
  futuras (nao patchadas) continuarem a verificar. A chave privada e gerada
  pelo servidor em `DATA_DIR/.ota-signing-key` (0600, PKCS#8) e o par publico
  em `DATA_DIR/.ota-signing-key.pub`; ambos entram no backup F6.1.
- Rotacao = novo par + reflash USB (a chave publica esta em NVS; nao ha
  caminho de rotacao por OTA sem confiar na chave antiga).
- Alternativa rejeitada: chave so no CI (impede releases self-hosted e obriga a
  um secret de longa duracao no CI, sem ganho no modelo de um dono).

### D3. Anti-downgrade lido da imagem, nao do protocolo

`build`/`min_build` vindos em `ota_begin` **nao sao assinados** e portanto nao
sao confiaveis. Regra no device, **antes** de `esp_ota_set_boot_partition`:

1. verificar a assinatura do manifesto (D2);
2. comparar `manifest.sha256`/`size` com o ficheiro escrito;
3. ler `esp_app_desc_t` **da imagem descarregada** (mapeada da particao
   inativa) e exigir `desc.build == manifest.build`;
4. exigir `manifest.build > build em execucao` e
   `manifest.build >= piso em NVS` e `manifest.target == alvo compilado`;
5. so depois `set_boot_partition`.
O maior build aceite e gravado em NVS **apos** `mark_app_valid_cancel_rollback`
(nao antes: uma imagem que faz rollback nao sobe o piso).

### D4. Tabelas de particoes (4 MB baseline; 8 MB para builds locais)

4 MB (`partitions-4mb.csv`, baseline de CI e de todas as releases):

| Particao | Tipo | Offset | Tamanho |
|---|---|---|---|
| nvs | data/nvs | 0x9000 | 0x8000 |
| otadata | data/ota | 0x11000 | 0x2000 |
| phy_init | data/phy | 0x13000 | 0x1000 |
| ota_0 | app/ota_0 | 0x20000 | 0x1E0000 |
| ota_1 | app/ota_1 | 0x200000 | 0x1E0000 |
| coredump | data/coredump | 0x3E0000 | 0x10000 |

8 MB (`partitions-8mb.csv`, so para builds locais/placas com mais flash):

| Particao | Tipo | Offset | Tamanho |
|---|---|---|---|
| nvs | data/nvs | 0x9000 | 0x8000 |
| otadata | data/ota | 0x11000 | 0x2000 |
| phy_init | data/phy | 0x13000 | 0x1000 |
| ota_0 | app/ota_0 | 0x20000 | 0x300000 |
| ota_1 | app/ota_1 | 0x320000 | 0x300000 |
| coredump | data/coredump | 0x620000 | 0x40000 |

- Layout igual nos 3 alvos; so o offset do bootloader muda (0x1000 no ESP32,
  0x0 nos RISC-V) e o `merge_bin` trata disso.
- App passa a ser gravada em **0x20000** no `merge_bin` (CI e
  `package.json`), nao 0x10000; `otadata` e escrito/erased explicitamente no
  procedimento de flash.
- `CONFIG_ESPTOOLPY_FLASHSIZE_4MB=y` em `sdkconfig.defaults`.
- Gate de CI: falha se a app (nao merged) passar de **90%** do slot (margem
  medida: 1,29 MB em 1,875 MB = 69% com a release v0.3.2; o gate apanha
  regressoes antes de um release).
- Coredump: `CONFIG_ESP_COREDUMP_ENABLE_TO_FLASH=y` (particao dedicada) para
  diagnosticar panics; se o espaco apertar, remover a particao e a config no
  mesmo PR.

### D5. TLS: CA do servidor fixada, folha rotavel, datas ignoradas

- Servidor gera no primeiro arranque, sem dependencias novas (WebCrypto +
  escritor DER minimo, como o responder mDNS): CA P-256 (10 anos) e folha P-256
  (90 dias, renovada com <30 dias) em `DATA_DIR/tls/` (0600).
- SANs da folha: `DNS:<MDNS_HOSTNAME>.local`, `DNS:<host configurado>` e
  `IP:<enderecos das interfaces>` **excluindo loopback, docker0, br-*, veth e
  outras bridges**. Antes de prometer ligacao por IP, um teste host tem de
  provar que o mbedTLS do IDF (e o do Pico) valida SAN de IP; se nao validar,
  a ligacao por IP nao e suportada e o device usa hostname/mDNS (documentado).
- Pinning: ESP32 usa `cert_pem`/`cert_len` com a CA (placeholder ~4 KB PEM,
  `main/ca_cert.h`; em NVS guarda-se DER ~400 B); remove-se
  `esp_crt_bundle_attach` e `CONFIG_MBEDTLS_CERTIFICATE_BUNDLE`, e
  `skip_cert_common_name_check=false`. Pico substitui o `ca_cert.h` da Google
  pela CA do servidor (patched no flash USB; sem OTA).
- `TLS_ENABLED=true` (default) serve **so** HTTPS/WSS no `PORT`; `false` serve
  so HTTP/WS e existe apenas para desenvolvimento. **Sem fallback automatico**
  de `wss://` para `ws://`: plaintext so se configurado explicitamente
  (`DEVICESDK_ALLOW_PLAINTEXT=1`, build de transicao). O heuristico "host com
  `:` = sem TLS" desaparece.
- Relogio: `CONFIG_MBEDTLS_HAVE_TIME_DATE=n` (default do IDF) no ESP32 e
  ausencia de `MBEDTLS_HAVE_TIME_DATE` no Pico: a validade temporal nao e
  verificada; a confianca vem da CA fixada. Consequencia documentada: **a
  rotacao da folha nao da revogacao** (uma folha antiga com chave comprometida
  continua a passar). Mitigacao barata: guardar em NVS o maior `notBefore` ja
  visto e recusar folhas com `notBefore` inferior (monotonico, nao depende de
  relogio); e uma barreira fraca, nao uma solucao de revogacao.
- CLI: TOFU em `~/.devicesdk/known_hosts.json` (fingerprint SHA-256 da CA),
  falha com instrucoes quando muda; `--insecure` explicito.
- Reverse proxy: modo **avancado**, documentado, nao default. O pin e a CA do
  proxy; o download OTA aceita um CA PEM fornecido pelo operador e o servidor
  continua a ver HTTP em loopback (`TRUST_PROXY`/`SECURE_COOKIES`).
- Backup: F6.1 inclui `.ota-signing-key` e `tls/*`. Como o arquivo pode
  restaurar a confianca da frota, a passphrase **passa a ser obrigatoria (ou
  avisada em destaque)** para backups de servidores com OTA/TLS ativos. A copia
  da flash de um device (que contem token e chaves) e material secreto, 0600.

## 3. Desenho OTA

### 3.1 Fluxo

1. Device liga-se por WSS e anuncia `capabilities` com `"ota"` e
   `firmware_build`.
2. O agente/utilizador pede a atualizacao (MCP `devicesdk_device_ota`, CLI
   `devicesdk ota <device> [--build N]`, dashboard) com `confirm`.
3. O servidor escolhe a release assinada do alvo (>= build actual e >=
   `min_build`), garante manifesto+assinatura em cache e envia
   `ota_begin {version, build, size, sha256, signature, manifest, path, nonce}`.
   `path` e um caminho fixo do servidor; **nao** ha URL absoluta.
4. O device fecha o WebSocket (liberta heap; um OTA ativo por device),
   reconstroi `https://<host configurado><path>` (ignora qualquer host vindo do
   servidor), descarrega sem seguir redirects, com a CA fixada e o token de
   device.
5. Stream para a particao inativa (`esp_ota_begin/write/end`), SHA-256 em
   streaming, e aplica D3 (assinatura do manifesto, hash, `esp_app_desc_t`,
   anti-downgrade) **antes** de `set_boot_partition`.
6. `set_boot_partition` + reboot. Falha antes disto: reporta `ota_result` na
   proxima ligacao; a particao ativa fica intacta.
7. O novo firmware arranca em `PENDING_VERIFY`. A saude e **TLS ok +
   `device_connected` aceite** pelo servidor; o servidor responde `ota_commit`
   com o `nonce`, o device valida-o e chama
   `esp_ota_mark_app_valid_cancel_rollback()`, e so entao grava o build em NVS.
   O timeout de commit conta **a partir da obtencao de IP, ~5 minutos** (cobre
   DHCP/AP lentos).
8. Sem `ota_commit` nesse prazo (ou 3 ligacoes falhadas), o device chama
   `esp_ota_mark_app_invalid_rollback_and_reboot()`.

### 3.2 Protocolo (mensagens novas)

| Direcao | Mensagem | Campos |
|---|---|---|
| device→server | `device_connected` | + `firmware_build` (uint32) e `ota` em `capabilities` |
| server→device | `ota_begin` | `version`, `build`, `size`, `sha256`, `signature`, `manifest`, `path`, `nonce` |
| device→server | `ota_progress` | `received`, `total`, `percent` (<=1/s) |
| device→server | `ota_result` | `ok`, `code`, `version`, `build`, `nonce` |
| server→device | `ota_commit` | `build`, `nonce` |
| ambos | `ota_abort` | `reason` |

- `nonce`: emitido pelo servidor por tentativa, de uso unico e validado no
  servidor (download, resultado e commit); substitui `expires_at`, que nao
  fazia sentido sem relogio.
- `code` estavel: `download_failed`, `hash_mismatch`, `signature_invalid`,
  `manifest_mismatch`, `downgrade`, `flash_error`, `too_large`, `aborted`.
- Limites: imagem <= slot; buffer 4 KB; `ota_progress` <=1/s; recusa em
  `ws://`; o servidor recusa `ota_begin` sem capacidade `ota`.

### 3.3 Servidor, scopes e superficies

- `GET /v1/projects/:p/devices/:d/ota/:build` (scope `device`): imagem do alvo
  do device; 404 se nao existir release valida; `Content-Length`,
  `X-OTA-Signature`, `X-OTA-SHA256`, `X-OTA-Manifest`.
- `POST /v1/projects/:p/devices/:d/ota` (scope `hardware` + `confirm`): instala
  a release assinada **mais recente**; `--build N` exige `admin`.
- `GET /v1/admin/ota/releases` / `POST /v1/admin/ota/sign` (scope `admin`):
  listar/assinar e cachear.
- Rate limit por device/IP e um OTA ativo por device; auditoria por operacao
  (device, de→para, resultado) e registo de falhas de assinatura.
- MCP: `devicesdk_device_ota` (hardware, `confirm`/`dry_run`) e
  `devicesdk_ota_releases` (read). Dashboard: botao "Atualizar firmware" com
  versao/build e progresso via watch.

### 3.4 Falhas e recuperacao

| Falha | Efeito | Recuperacao |
|---|---|---|
| Download interrompido / power-cut a escrever | particao inativa invalida | reboot para a ativa; retry |
| Hash/assinatura/manifesto/desc invalidos | nada e comutado | `ota_result`; retry |
| Power-cut depois de `set_boot_partition`, antes do commit | arranca `PENDING_VERIFY` | rollback automatico no reset |
| Imagem nova sem rede | `PENDING_VERIFY` | rollback automatico |
| Imagem nova liga mas handshake nao e aceite | sem `ota_commit` | rollback automatico |
| Reset durante o commit | commit nao confirmado | rollback automatico |
| Tabela de particoes errada (so USB) | nao boota | UART: `esptool` com BOOT+RESET, `erase_flash` + merged |
| NVS apagada | placeholders/OTP sem seed | reflash USB |

- Sem secure boot/eFuses: o UART (BOOT+RESET) recupera sempre qualquer brick
  de software; e o ultimo recurso documentado no runbook.
- OTA nunca escreve bootloader, tabela, NVS nem `otadata` fora do
  `set_boot_partition`; o pior caso e voltar a imagem anterior.

## 4. Desenho TLS por plataforma

- **ESP32**: `main/ca_cert.h` com placeholder de CA (~4 KB PEM), CA efetiva em
  NVS (DER ~400 B); `esp_websocket_client_config_t.cert_pem` +
  `transport = OVER_SSL`; handshake so depois de IP. `CONFIG_MBEDTLS_HAVE_TIME_DATE=n`
  e `CONFIG_MBEDTLS_CERTIFICATE_BUNDLE=n` explicitos.
- **Pico**: `src/ca_cert.h` passa a placeholder patched no flash; mantem
  `altcp_tls` + `mbedtls_ssl_set_hostname`; sem OTA, CA nova exige USB.
- `downloadFirmware.ts` ganha `OLD_CA`/`OLD_OTA_PUBKEY` com os mesmos
  invariantes de tamanho; CA e chave publica saem de `DATA_DIR/tls/ca.pem` e
  `DATA_DIR/.ota-signing-key.pub`; o checksum ESP e recalculado depois.
- Placeholders de CA/chave entram na P1 (inativos) para que o **unico** reflash
  da frota ja os instale.

## 5. Fases e criterios de aceitacao

| Fase | Entrega | Aceitacao | Testes |
|---|---|---|---|
| P1a | Particoes 4/8 MB, bootloader com rollback, flash size 4 MB, app a 0x20000 no merge/package.json, otadata explicito, placeholders ca/ota_pubkey (inativos), sdkconfig guards | build 3 alvos; app <=90% do slot; `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y`, `ANTI_ROLLBACK=n`, `SECURE_BOOT=n`, `SECURE_FLASH_ENC_ENABLED=n`, `TASK_WDT_PANIC=y` verificados por script de CI; dispositivo arranca e reverte uma imagem invalida | host: parser/limites; placa: flash+rollback |
| P1b | Config em NVS + `cfg_hash`/ressemeadura + `firmware_build` no handshake | token novo apos flash USB e usado; imagem OTA nao mexe na NVS; build reportado | host: regra de seed; placa: 2 flash com tokens diferentes |
| P2 | CI publica `*-app.bin`; manifesto+assinatura+cache; endpoints admin; verificacao da proveniencia do asset | assinatura e manifesto verificam no host (mbedTLS/Node); cache por alvo/versao | server e2e com imagem sintetica |
| P3 | Cliente OTA ESP32 (fecha WS, download sem redirect, D3, nonce, commit com timeout de IP) + rollback + um OTA por device | HIL atualiza C61 por LAN; manifesto/hash/desc adulterados rejeitados; power-cut a >50% volta atras; imagem sem commit faz rollback; heap medido | HIL (C61) + host |
| P4 | TLS no servidor (CA/folha, `TLS_ENABLED`) + pin ESP32 + SAN IP test | folha nova sem reflash; CA errada rejeitada; sem fallback para ws | host (TLS, renovacao, SAN) + placa |
| P5 | Pin no Pico + runbook USB | CA patchada verificada; hostname/mDNS (IP so se o teste SAN passar) | host + placa Pico |
| P6 | CLI TOFU + MCP/CLI/dashboard + docs | TOFU detecta mudanca; docs completas | cli/mcp e2e |
| P7 | Endurecimento: rate limits, auditoria, gate de tamanho, HIL noturno | HIL verde 3 noites | CI |

**Reflash da frota:** P1a/P1b/P3 (e P4 se entrar na mesma release) sao
desenvolvidas com reflash USB de placas de laboratorio. O **unico** reflash USB
da frota acontece na release que ja contenha P1a+P1b+P3 (com os placeholders de
CA/chave da P1a preenchidos pelo servidor); a partir dai todas as atualizacoes
sao OTA. Se o dono preferir separar, cada fase intermedia exige um reflash USB
adicional (registar na release notes).

## 6. Riscos, medicoes e recuperacao

- **Brick de OTA**: A/B + rollback + nunca tocar bootloader/NVS; recuperacao
  UART com `esptool` (BOOT+RESET) sempre disponivel.
- **Brick de particoes**: so no reflash USB; backup previo da flash (material
  sensivel, 0600) e recuperacao UART garantida antes da mudanca.
- **Chave OTA perdida**: devices actuais so aceitam a chave antiga; reflash USB.
  O backup F6.1 inclui a chave.
- **CA comprometida**: nova CA + reflash USB (ESP32 e Pico). A folha roda sem
  tocar nos devices (sem revogacao, ver D5).
- **Memoria/DoS**: fechar o WS durante o download e medir heap livre em C3;
  um OTA ativo por device; rate limit; recusa de imagens acima do slot.
- **Espaco**: 4 MB com slots de 1,875 MB; a app v0.3.2 ocupa 69-69% (merged
  1,18-1,29 MB); o gate de 90% falha o CI antes de um release que nao caiba.

## 7. Decisoes que precisam do utilizador

Recomendacoes do desenho, escolha final do dono:

1. **Chave OTA**: no servidor por deployment (recomendado) vs so CI.
2. **Transicao `ws://`**: cortar ja (recomendado; `TLS_ENABLED=false` so em
   desenvolvimento) vs uma release com `DEVICESDK_ALLOW_PLAINTEXT=1`.
3. **Proxy TLS**: modo avancado documentado (recomendado) vs suporte de primeira
   classe desde a P4.
4. **8 MB**: 4 MB em todas as releases (recomendado) vs 8 MB default no C61.
5. **Assinatura**: ECDSA P-256/DER (recomendado).
6. **Scope**: `hardware`+`confirm` para instalar a release mais recente;
   `--build N` e assinatura exigem `admin` (recomendado), com rate limit e
   auditoria.
