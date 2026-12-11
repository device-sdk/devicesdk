---
"@devicesdk/server": patch
---

OAuth hardening: authorization codes are consumed atomically after every validation passes, so concurrent exchanges yield exactly one token and a failed attempt does not burn the code. Dynamic client registration now allowlists redirect URIs (https any host, http on loopback/private-LAN/.local, native-app schemes) and rejects scriptable schemes and userinfo, with bounded list count and URI length. The consent page shows the client id and the redirect destination. The CLI approval page only renders after the verification code is typed and submitted, so an attacker-supplied link cannot bind a pending code to a logged-in session.
