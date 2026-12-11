---
"@devicesdk/server": patch
"@devicesdk/dashboard": patch
---

Store session tokens as HMAC-SHA256 hashes instead of plaintext. Session lookup and logout hash the presented cookie value, so a database dump no longer yields replayable sessions. Migration 0032 deletes existing sessions (one-time re-login) because SQLite cannot re-hash them in place. The dashboard e2e seed mirrors the hash for its fixture session.
