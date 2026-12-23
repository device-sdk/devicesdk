---
"@devicesdk/cli": patch
---

Classify TLS and URL-scheme failures from fetch/WebSocket error causes into stable JSON error codes with actionable hints: `tls_untrusted_ca` (self-signed/untrusted CA, with where the server CA lives at `DATA_DIR/tls/ca.pem` and how to set `NODE_EXTRA_CA_CERTS` before Node starts), `tls_hostname_mismatch`, `tls_cert_expired`, `tls_cert_not_yet_valid`, `tls_required` (`http://` against a TLS server) and `plaintext_server` (`https://` against an explicit plaintext dev server). Applies to every command including `login`, `whoami`, `env`, direct download helpers and `logs` WebSockets; existing HTTP error codes are unchanged. Help text and examples now show `https://` for the default TLS server and explain `http://` only for explicit plaintext development servers; bare hosts and mDNS discovery keep the backwards-compatible `http://` default and fail with `tls_required` plus the exact `https://`/`NODE_EXTRA_CA_CERTS` fix instead of a cryptic `fetch failed`.
