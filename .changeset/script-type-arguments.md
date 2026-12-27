---
"@devicesdk/server": patch
---

A script from the dashboard editor or MCP whose only TypeScript syntax is a type argument, such as `kv.get<number>("count")`, works. The server read it as JavaScript, where it is a comparison, and the script failed with `number is not defined`.
