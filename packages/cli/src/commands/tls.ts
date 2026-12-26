import { createDecipheriv, createHash, scryptSync } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	getApiUrl,
	probeTlsEndpoint,
	tlsRequiredError,
} from "../api/shared.js";
import { type TlsStatus, tlsStatus } from "../api/tls.js";
import { requireAuth } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import {
	emitJsonError,
	emitJsonSuccess,
	failOptions,
	isJsonMode,
} from "../output.js";

interface TlsOptions {
	json?: boolean;
	insecure?: boolean;
}

const knownHosts = () => join(homedir(), ".devicesdk", "known_hosts.json");

function failTlsIdentity(message: string, hint: string, code: string): never {
	if (isJsonMode()) {
		emitJsonError(message, {
			code,
			hint,
			docs: "https://docs.devicesdk.com/cli/tls/",
		});
	} else {
		console.error(`✗ Error: ${message}`);
		console.error(`  ${hint}`);
	}
	process.exit(EXIT.DEPLOY_ERROR);
}

/**
 * Identity-inspecting TLS subcommands need an explicit https:// URL. On
 * http:// only claim the server speaks TLS when the probe actually confirms
 * a TLS handshake at that host/port; otherwise explain that a TLS identity
 * cannot be inspected without claiming the endpoint is a TLS server.
 */
async function requireHttpsApiUrl(): Promise<string> {
	const apiUrl = await getApiUrl();
	let url: URL | null = null;
	try {
		url = new URL(apiUrl);
	} catch {
		// fall through to the generic https-required error below
	}
	if (url?.protocol === "https:") return apiUrl;
	if (url?.protocol === "http:") {
		const probe = await probeTlsEndpoint(apiUrl);
		if (probe === "tls") {
			const error = tlsRequiredError(apiUrl);
			failTlsIdentity(
				error.message,
				error.hint ?? "",
				error.code ?? "tls_required",
			);
		}
		if (probe === "not_tls") {
			failTlsIdentity(
				`The server at ${url.host} does not speak TLS at ${apiUrl}; a plain HTTP endpoint has no TLS identity to inspect.`,
				"TLS identity commands require an https:// URL for a server with TLS enabled (or an HTTPS reverse proxy). A plain HTTP endpoint has no TLS identity to inspect at that URL.",
				"tls_identity_unavailable",
			);
		}
		failTlsIdentity(
			`Could not reach ${url.host} to inspect a TLS identity.`,
			`TLS identity commands require an https:// URL for a server with TLS enabled (or an HTTPS reverse proxy). Check that a server is reachable at ${apiUrl}; no TLS identity was observed.`,
			"tls_identity_unavailable",
		);
	}
	failTlsIdentity(
		`TLS identity commands require an https:// URL, but the CLI is configured with ${apiUrl}.`,
		"Set DEVICESDK_API_URL or --host to an https:// URL for a server with TLS enabled (or an HTTPS reverse proxy).",
		"tls_identity_unavailable",
	);
}

interface PeerChain {
	leafPem: string;
	leafFingerprint: string;
	caPem: string;
	caFingerprint: string;
}

/**
 * Reads the server chain without trusting it. The anchor is the self-signed CA
 * the server presents (our CA is always self-signed), never the leaf: a server
 * that only sends its leaf cannot be pinned or verified.
 */
async function peerChain(url: string): Promise<PeerChain | null> {
	const parsed = new URL(url);
	if (parsed.protocol !== "https:") return null;
	const { connect } = await import("node:tls");
	const { X509Certificate, createHash: hash } = await import("node:crypto");
	return new Promise((resolve) => {
		const socket = connect(
			{
				host: parsed.hostname,
				port: Number(parsed.port || 443),
				...(isIP(parsed.hostname) ? {} : { servername: parsed.hostname }),
				rejectUnauthorized: false,
				timeout: 10_000,
			},
			() => {
				const chain: InstanceType<typeof X509Certificate>[] = [];
				let cert = socket.getPeerCertificate(true);
				const seen = new Set<Buffer>();
				while (cert) {
					const raw = cert.raw as Buffer | undefined;
					if (!raw || raw.length === 0 || seen.has(raw)) break;
					seen.add(raw);
					chain.push(new X509Certificate(raw));
					const issuer = cert.issuerCertificate as typeof cert | undefined;
					if (!issuer || issuer === cert) break;
					cert = issuer;
				}
				const leaf = chain[0];
				const ca = chain.find(
					(candidate) => candidate.ca && candidate.subject === candidate.issuer,
				);
				const output =
					leaf && ca
						? {
								leafPem: leaf.toString(),
								leafFingerprint: hash("sha256").update(leaf.raw).digest("hex"),
								caPem: ca.toString(),
								caFingerprint: hash("sha256").update(ca.raw).digest("hex"),
							}
						: null;
				socket.end();
				resolve(output);
			},
		);
		socket.setTimeout(10_000, () => {
			socket.destroy();
			resolve(null);
		});
		socket.on("error", () => resolve(null));
	});
}

/** Reconnects with the presented CA as the only anchor and checks the leaf. */
async function verifyPeerChain(
	url: string,
	caPem: string,
	leafFingerprint: string,
): Promise<boolean> {
	const parsed = new URL(url);
	if (parsed.protocol !== "https:") return false;
	const { connect } = await import("node:tls");
	const { createHash: hash } = await import("node:crypto");
	return new Promise((resolve) => {
		const socket = connect(
			{
				host: parsed.hostname,
				port: Number(parsed.port || 443),
				...(isIP(parsed.hostname) ? {} : { servername: parsed.hostname }),
				ca: caPem,
				rejectUnauthorized: true,
				timeout: 10_000,
			},
			() => {
				const leaf = socket.getPeerCertificate();
				const actual = leaf?.raw
					? hash("sha256").update(leaf.raw).digest("hex")
					: null;
				const ok = socket.authorized && actual === leafFingerprint;
				socket.end();
				resolve(ok);
			},
		);
		socket.setTimeout(10_000, () => {
			socket.destroy();
			resolve(false);
		});
		socket.on("error", () => resolve(false));
	});
}

function hostKey(url: string): string {
	return new URL(url).host;
}

function readKnown(): Record<string, string> {
	try {
		return JSON.parse(readFileSync(knownHosts(), "utf-8")) as Record<
			string,
			string
		>;
	} catch {
		return {};
	}
}

function saveKnown(host: string, fingerprint: string): void {
	mkdirSync(join(homedir(), ".devicesdk"), { recursive: true, mode: 0o700 });
	const all = readKnown();
	all[host] = fingerprint;
	writeFileSync(knownHosts(), `${JSON.stringify(all, null, 2)}\n`, {
		mode: 0o600,
	});
	chmodSync(knownHosts(), 0o600);
}

function pinCa(
	host: string,
	fingerprint: string,
	insecure: boolean | undefined,
): void {
	if (insecure) return;
	const known = readKnown();
	if (!known[host]) {
		saveKnown(host, fingerprint);
		console.error(`Pinned ${host} CA (TOFU): ${fingerprint}`);
		return;
	}
	if (known[host] !== fingerprint) {
		failTlsIdentity(
			`CA fingerprint changed for ${host}: ${known[host]} -> ${fingerprint}`,
			"Find out why it changed; use --insecure only for a deliberate change.",
			"tls_identity_changed",
		);
	}
}

async function verifiedCa(
	apiUrl: string,
	options: TlsOptions,
	host: string,
): Promise<PeerChain> {
	const chain = await peerChain(apiUrl);
	if (!chain) {
		const message =
			"Cannot verify the TLS peer CA (plain HTTP, connection failed, or the server did not send its CA chain); refusing a self-declared fingerprint.";
		if (options.insecure) {
			console.error(`Warning: ${message}`);
		} else {
			failTlsIdentity(
				message,
				"Check that the https:// address reaches the server.",
				"tls_identity_unavailable",
			);
		}
		return { leafPem: "", leafFingerprint: "", caPem: "", caFingerprint: "" };
	}
	// Verify the chain before any authenticated request (and before pinning).
	if (!(await verifyPeerChain(apiUrl, chain.caPem, chain.leafFingerprint))) {
		failTlsIdentity(
			"TLS peer chain does not verify against the observed CA",
			"Something between this computer and the server can be changing the connection.",
			"tls_untrusted_ca",
		);
	}
	pinCa(host, chain.caFingerprint, options.insecure);
	return chain;
}

/** Authenticated status fetched over the verified, CA-pinned connection. */
async function verifiedTlsStatus(
	apiUrl: string,
	token: string,
	caPem: string,
): Promise<TlsStatus> {
	const { request } = await import("node:https");
	const url = new URL("/v1/admin/tls", apiUrl);
	return new Promise((resolve, reject) => {
		const req = request(
			{
				host: url.hostname,
				port: Number(url.port || 443),
				path: url.pathname,
				method: "GET",
				ca: caPem,
				rejectUnauthorized: true,
				...(isIP(url.hostname) ? {} : { servername: url.hostname }),
				headers: { Authorization: `Bearer ${token}` },
				timeout: 10_000,
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on("data", (chunk) => chunks.push(chunk as Buffer));
				res.on("end", () => {
					const text = Buffer.concat(chunks).toString("utf-8");
					if (!res.statusCode || res.statusCode >= 400) {
						reject(new Error(`${res.statusCode}: ${text}`));
						return;
					}
					const parsed = JSON.parse(text) as { result: TlsStatus };
					resolve(parsed.result);
				});
			},
		);
		req.on("timeout", () =>
			req.destroy(new Error("TLS status request timed out")),
		);
		req.on("error", reject);
		req.end();
	});
}

async function status(options: TlsOptions): Promise<void> {
	const apiUrl = options.insecure
		? await getApiUrl()
		: await requireHttpsApiUrl();
	const host = hostKey(apiUrl);
	const chain = await verifiedCa(apiUrl, options, host);
	const token = await requireAuth();
	const status =
		chain.caPem && chain.caFingerprint
			? await verifiedTlsStatus(apiUrl, token, chain.caPem)
			: await tlsStatus(token);
	if (!chain.caFingerprint && !options.insecure) {
		process.exit(EXIT.DEPLOY_ERROR);
	}
	if (isJsonMode(options)) {
		emitJsonSuccess({ tls: status, fingerprint: chain.caFingerprint });
		return;
	}
	console.log(`enabled        : ${status.enabled}`);
	console.log(`plaintext      : ${status.allow_plaintext}`);
	console.log(`CA fingerprint : ${status.fingerprint}`);
	console.log(
		`peer CA        : ${chain.caFingerprint || "unverified (--insecure)"}`,
	);
	console.log(`leaf not after : ${status.not_after}`);
	console.log(
		`SANs           : ${[...status.sans.dns, ...status.sans.ips].join(", ")}`,
	);
	if (status.pinned_ca) console.log("pinned CA     : operator file");
}

export async function tlsStatusCommand(options: TlsOptions): Promise<void> {
	await status(options);
}

export async function tlsFingerprintCommand(
	options: TlsOptions,
): Promise<void> {
	const apiUrl = await requireHttpsApiUrl();
	const chain = await verifiedCa(apiUrl, options, hostKey(apiUrl));
	const fingerprint = chain.caFingerprint;
	if (!fingerprint) process.exit(EXIT.DEPLOY_ERROR);
	if (isJsonMode(options)) {
		emitJsonSuccess({ fingerprint });
		return;
	}
	console.log(fingerprint);
}

function decryptKey(
	blob: import("../api/tls.js").EncryptedStandbyCa,
	passphrase: string,
): string {
	const decipher = createDecipheriv(
		"aes-256-gcm",
		scryptSync(passphrase, Buffer.from(blob.salt, "base64"), 32),
		Buffer.from(blob.iv, "base64"),
	);
	decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
	return Buffer.concat([
		decipher.update(Buffer.from(blob.ciphertext, "base64")),
		decipher.final(),
	]).toString("utf-8");
}

export async function tlsExportStandbyCommand(
	options: TlsOptions & {
		passphraseFile?: string;
		out?: string;
	},
): Promise<void> {
	const token = await requireAuth();
	if (!options.passphraseFile || !options.out) {
		failOptions("--passphrase-file and --out are required");
	}
	const passphrase = readFileSync(options.passphraseFile, "utf-8").replace(
		/\r?\n$/,
		"",
	);
	if (passphrase.length < 12) {
		failOptions("passphrase must be at least 12 characters");
	}
	const { tlsExportStandby, tlsConfirmStandby } = await import("../api/tls.js");
	const blob = await tlsExportStandby(token, passphrase);
	writeFileSync(options.out, `${JSON.stringify(blob, null, 2)}\n`, {
		mode: 0o600,
	});
	chmodSync(options.out, 0o600);
	const plain = decryptKey(blob, passphrase);
	if (!plain.includes("PRIVATE KEY"))
		throw new Error("decrypted CA key is invalid");
	await tlsConfirmStandby(
		token,
		blob.key_id,
		createHash("sha256").update(plain).digest("hex"),
	);
	if (isJsonMode(options)) {
		emitJsonSuccess({ keyId: blob.key_id, path: options.out });
		return;
	}
	console.log(
		`✓ standby CA key ${blob.key_id.slice(0, 16)}… written to ${options.out}`,
	);
}

export async function tlsConfirmStandbyCommand(
	options: TlsOptions & {
		file?: string;
		passphraseFile?: string;
	},
): Promise<void> {
	const token = await requireAuth();
	if (!options.file || !options.passphraseFile) {
		failOptions("--file and --passphrase-file are required");
	}
	const passphrase = readFileSync(options.passphraseFile, "utf-8").replace(
		/\r?\n$/,
		"",
	);
	const blob = JSON.parse(
		readFileSync(options.file, "utf-8"),
	) as import("../api/tls.js").EncryptedStandbyCa;
	const { tlsConfirmStandby } = await import("../api/tls.js");
	const plain = decryptKey(blob, passphrase);
	await tlsConfirmStandby(
		token,
		blob.key_id,
		createHash("sha256").update(plain).digest("hex"),
	);
	if (isJsonMode(options)) {
		emitJsonSuccess({ keyId: blob.key_id, confirmed: true });
		return;
	}
	console.log(`✓ standby CA ${blob.key_id.slice(0, 16)}… confirmed`);
}
