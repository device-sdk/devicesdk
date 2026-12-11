---
"@devicesdk/server": patch
"@devicesdk/cli": patch
---

OAuth hardening: authorization codes are consumed atomically after every validation passes, so concurrent exchanges yield exactly one token and a failed attempt does not burn the code. Dynamic client registration now allowlists redirect URIs (https any host, http on loopback/private-LAN/.local, native-app schemes) and rejects scriptable and non-navigational schemes plus userinfo, with bounded list count and URI length; the same policy is re-checked at authorization time. The consent page shows the client id and the redirect destination. The CLI approval page only renders after the verification code is typed and submitted, and the login prompt now asks the user to enter that code in the browser.
