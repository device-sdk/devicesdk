---
"@devicesdk/cli": patch
---

CLI reliability fixes:

- `dev` no longer deletes the shared `.devicesdk` directory on shutdown - only
  its own generated files are removed, so `build`/`deploy`/`flash` state
  survives Ctrl-C. Config discovery matches the other commands (parent
  directories), `--port` is validated, unprivileged bind failures are reported
  separately from "port in use", workerd crashes restart with bounded backoff,
  startup script errors keep the watcher alive, SIGTERM is handled, and
  generated type files no longer trigger a rebuild loop.
- `flash`: the ESP32 flow only flashes a board that appears after the wait
  starts (no more flashing an unrelated pre-connected serial device), prints
  targeted permission/"already connected" guidance, and no longer passes the
  removed `--verify` flag to esptool v5. Pico flashing works on Windows
  (removable volumes via PowerShell) and verifies the copy by size.
- Simulator: `onCron` fires with server-style scheduling (once per matching
  minute, no overlap, missed minutes skipped) and sends after the UI disconnects
  fail with a clear error. `VARS` comes only from an explicit `.dev.vars` file
  next to `devicesdk.ts` (never the shell environment, which carries tokens),
  the generated `config.capnp` is written `0600` and removed on the give-up
  restart path, loading more than 100 vars prints a truncation warning, and
  `init` adds `.dev.vars` to the generated `.gitignore`.
- `logs`: WebSocket handshake timeout (fatal for a one-shot run, a normal
  reconnect in `--tail`), reconnect budget only resets after a connection
  survives 5s (and only once: later failed connects are counted, so `--tail`
  cannot reconnect forever), and `--lines`/`--level` are validated.
- `init` validates the project id slug, `deploy` checks the script size locally
  and reports per-device failures (non-zero exit on partial failure, while
  still uploading entities for the published devices and reporting their
  versions), `status`
  and `whoami` report the right exit codes, mDNS discovery retransmits queries
  instead of relying on one lossy packet, `inspect` no longer hangs on piped
  EOF during a reboot prompt, and unexpected errors are reported without a raw
  stack trace (unless verbose).

- `inspect`: prompting after stdin ends (piped input) no longer calls
  `rl.prompt()` on a closed interface (`ERR_USE_AFTER_CLOSE`); a piped reboot
  aborts cleanly, buffered lines after `exit`/`quit` are ignored, and the REPL
  drains its queue before exiting.
- `flash`: the ESP32 port wait notices an unplug/replug of the same device node
  while it waits; Pico treats a file already consumed by the bootloader
  (`ENOENT` after `copyFile` resolved) as success.
