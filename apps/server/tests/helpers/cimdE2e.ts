import { createServer, request as httpsRequest, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import type { CimdServiceHooks } from "../../src/oauth/cimd/service";
import { generateTestTlsCert, type TestTlsCert } from "./tlsCert";

export interface DocSpec {
	status?: number;
	headers?: Record<string, string>;
	body: string;
	delayMs?: number;
}

export function metadataDoc(
	clientId: string,
	clientName = "CIMD Example Client",
	redirectUris = ["http://127.0.0.1:9999/callback"],
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		client_id: clientId,
		client_name: clientName,
		redirect_uris: redirectUris,
		grant_types: ["authorization_code"],
		response_types: ["code"],
		token_endpoint_auth_method: "none",
		...overrides,
	};
}

export class CimdDocServer {
	readonly host = "client.example.test";
	readonly docs = new Map<string, DocSpec>();
	fetchCount = 0;
	resolverCalls = 0;
	port = 0;
	private tls: TestTlsCert | null = null;
	private server: Server | null = null;
	private timers = new Set<ReturnType<typeof setTimeout>>();

	async start(): Promise<this> {
		this.tls = generateTestTlsCert(this.host);
		this.server = createServer(
			{ cert: this.tls.certPem, key: this.tls.keyPem },
			(req, res) => {
				this.fetchCount++;
				const spec = this.docs.get(req.url ?? "");
				const send = () => {
					if (res.destroyed) return;
					if (!spec) {
						res.writeHead(404, { "content-type": "text/plain" });
						res.end("not found");
						return;
					}
					try {
						res.writeHead(spec.status ?? 200, {
							"content-type": "application/json",
							"cache-control": "no-store",
							...(spec.headers ?? {}),
						});
						res.end(spec.body);
					} catch {
						// The client may have timed out/destroyed the request.
					}
				};
				if (spec?.delayMs && spec.delayMs > 0) {
					const timer = setTimeout(() => {
						this.timers.delete(timer);
						send();
					}, spec.delayMs);
					this.timers.add(timer);
				} else {
					send();
				}
			},
		);
		await new Promise<void>((resolve) => {
			this.server?.listen(0, "127.0.0.1", resolve);
		});
		this.port = (this.server.address() as AddressInfo).port;
		return this;
	}

	setDoc(
		path: string,
		overrides: Record<string, unknown> = {},
		headers: Record<string, string> = {},
		clientName = "CIMD Example Client",
		redirectUris = ["http://127.0.0.1:9999/callback"],
	): void {
		this.docs.set(path, {
			headers,
			body: JSON.stringify(
				metadataDoc(this.url(path), clientName, redirectUris, overrides),
			),
		});
	}

	setRaw(path: string, spec: DocSpec): void {
		this.docs.set(path, spec);
	}

	url(path: string): string {
		return `https://${this.host}${path}`;
	}

	hooks(overrides: Partial<CimdServiceHooks> = {}): CimdServiceHooks {
		return {
			resolver: async () => {
				this.resolverCalls++;
				return [{ address: "127.0.0.1", family: 4 }];
			},
			connector: (options, callback) => {
				const port = this.port;
				const cert = this.tls?.certPem;
				return httpsRequest({ ...options, port, ca: cert }, callback);
			},
			allowLoopbackForTests: true,
			...overrides,
		};
	}

	async close(): Promise<void> {
		for (const timer of this.timers) clearTimeout(timer);
		this.timers.clear();
		this.server?.closeAllConnections?.();
		if (this.server) {
			const server = this.server;
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
		this.server = null;
		this.tls?.cleanup();
		this.tls = null;
	}
}
