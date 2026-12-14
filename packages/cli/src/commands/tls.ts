import { createDecipheriv, createHash, scryptSync } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getApiUrl } from "../api/shared.js";
import { tlsStatus } from "../api/tls.js";
import { requireAuth } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import { emitJsonSuccess, isJsonMode } from "../output.js";

interface TlsOptions {
	json?: boolean;
	insecure?: boolean;
}

const knownHosts = () => join(homedir(), ".devicesdk", "known_hosts.json");

interface PeerChain {
	caFingerprint: string;
	caPem: string;
}

async function peerChain(url: string): Promise<PeerChain | null> {
	const parsed = new URL(url);
	if (parsed.protocol !== "https:") return null;
	const { connect } = await import("node:tls");
	const { X509Certificate, createHash } = await import("node:crypto");
	return new Promise((resolve) => {
		const socket = connect(
			{
				host: parsed.hostname,
				port: Number(parsed.port || 443),
				servername: parsed.hostname,
				rejectUnauthorized: false,
				timeout: 5000,
			},
			() => {
				const seen = new Set<string>();
				let cert = socket.getPeerCertificate(true);
				let ca: typeof cert | null = null;
				while (cert) {
					const raw = cert.raw as Buffer | undefined;
					if (!raw || raw.length === 0) break;
					const fp = createHash("sha256").update(raw).digest("hex");
					if (seen.has(fp)) break;
					seen.add(fp);
					ca = cert;
					const issuer = cert.issuerCertificate as typeof cert | undefined;
					if (!issuer || issuer === cert) break;
					cert = issuer;
				}
				const output = ca?.raw
					? {
							caFingerprint: createHash("sha256")
								.update(ca.raw as Buffer)
								.digest("hex"),
							caPem: new X509Certificate(ca.raw as Buffer).toString(),
						}
					: null;
				socket.end();
				resolve(output);
			},
		);
		socket.setTimeout(5000, () => {
			socket.destroy();
			resolve(null);
		});
		socket.on("error", () => resolve(null));
	});
}

async function verifyPeerChain(url: string, caPem: string): Promise<boolean> {
	const parsed = new URL(url);
	if (parsed.protocol !== "https:") return false;
	const { connect } = await import("node:tls");
	return new Promise((resolve) => {
		const socket = connect(
			{
				host: parsed.hostname,
				port: Number(parsed.port || 443),
				servername: parsed.hostname,
				ca: caPem,
				rejectUnauthorized: true,
				timeout: 5000,
			},
			() => {
				const ok = socket.authorized;
				socket.end();
				resolve(ok);
			},
		);
		socket.setTimeout(5000, () => {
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

async function status(options: TlsOptions): Promise<void> {
	const token = await requireAuth();
	const status = await tlsStatus(token);
	const host = hostKey(await getApiUrl());
	const apiUrl = await getApiUrl();
	const chain = await peerChain(apiUrl);
	if (!chain) {
		const message =
			"Cannot observe the TLS peer certificate (plain HTTP or connection failed); refusing to trust a self-declared fingerprint.";
		if (options.insecure) {
			console.error(`Warning: ${message}`);
		} else {
			console.error(`✗ ${message}`);
			process.exit(EXIT.DEPLOY_ERROR);
		}
	}
	const pinnedPrint = chain?.caFingerprint ?? status.fingerprint;
	if (chain && !(await verifyPeerChain(apiUrl, chain.caPem))) {
		console.error("✗ TLS peer chain does not verify against the observed CA");
		process.exit(EXIT.DEPLOY_ERROR);
	}
	const known = readKnown();
	if (!options.insecure) {
		if (!known[host]) {
			saveKnown(host, pinnedPrint);
			console.error(`Pinned ${host} CA (TOFU): ${pinnedPrint}`);
		} else if (known[host] !== pinnedPrint) {
			const message = `CA fingerprint changed for ${host}: ${known[host]} -> ${pinnedPrint}`;
			console.error(`✗ ${message}`);
			console.error(
				"  Review the rotation; use --insecure only for a deliberate change.",
			);
			process.exit(EXIT.DEPLOY_ERROR);
		}
	}
	if (isJsonMode(options)) {
		emitJsonSuccess({ tls: status, fingerprint: pinnedPrint });
		return;
	}
	console.log(`enabled        : ${status.enabled}`);
	console.log(`plaintext      : ${status.allow_plaintext}`);
	console.log(`CA fingerprint : ${status.fingerprint}`);
	console.log(`peer fingerprint: ${pinnedPrint}`);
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
	const token = await requireAuth();
	const status = await tlsStatus(token);
	const chain = await peerChain(await getApiUrl());
	if (!chain && !options.insecure) {
		console.error(
			"✗ Cannot observe the TLS peer; refusing a self-declared fingerprint.",
		);
		process.exit(EXIT.DEPLOY_ERROR);
	}
	const fingerprint = chain?.caFingerprint ?? status.fingerprint;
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
		console.error("✗ --passphrase-file and --out are required");
		process.exit(EXIT.CONFIG_INVALID);
	}
	const passphrase = readFileSync(options.passphraseFile, "utf-8").replace(
		/\r?\n$/,
		"",
	);
	if (passphrase.length < 12) {
		console.error("✗ passphrase must be at least 12 characters");
		process.exit(EXIT.CONFIG_INVALID);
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
		console.error("✗ --file and --passphrase-file are required");
		process.exit(EXIT.CONFIG_INVALID);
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
	console.log(`✓ standby CA ${blob.key_id.slice(0, 16)}… confirmed`);
}
