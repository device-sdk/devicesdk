// Test-only preload for `bun test` (wired in bunfig.toml). CI and developer
// shells often export HTTP(S)_PROXY variables; the CIMD transport deliberately
// rejects any non-empty proxy variable (in any capitalization) while the CIMD
// suite uses injected resolvers/connectors or a local loopback server.
//
// Production is unaffected: this file is never imported by `src/` or the
// server entrypoint, so the boot-time and per-request fail-closed checks stay
// in force. Proxy tests set and restore their own variables explicitly.
const PROXY_ENV_KEYS = [
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"ALL_PROXY",
	"NO_PROXY",
	"http_proxy",
	"https_proxy",
	"all_proxy",
	"no_proxy",
] as const;

for (const key of PROXY_ENV_KEYS) {
	// Bun 1.3.14's `delete process.env.X` does not unset the native environment
	// seen by node:https; assigning an empty value does. Remove the JS property
	// afterwards so tests see it as absent.
	process.env[key] = "";
	delete process.env[key];
}
