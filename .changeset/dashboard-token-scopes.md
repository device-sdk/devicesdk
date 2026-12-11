---
"@devicesdk/dashboard": minor
---

Tokens page: creating an API token now selects its scopes. Read + write are pre-selected; hardware and admin are opt-in and flagged because they can actuate physical devices or take full account control. The token table shows each token's scopes, and the create dialog refuses an empty scope selection. Works against servers without scopes (the field is simply absent), and starts sending the scopes as soon as the scoped server is deployed.
