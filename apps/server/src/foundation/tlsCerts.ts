import { createHash, randomBytes, scrypt, X509Certificate } from "node:crypto";
import {
	chmod,
	mkdir,
	open,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { networkInterfaces, hostname as osHostname } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { logger } from "./logger";
import { isVirtualInterface } from "./networkInterfaces";
import { derToPem, pemToDer, rawEcdsaToDer } from "./otaCrypto";
import { StandbyConfirmError } from "./otaKeys";

/**
 * Zero-dependency X.509 (plans/008/017 D5/P4).
 *
 * P-256 keys come from WebCrypto; the certificate builder emits the minimal
 * DER profile mbedTLS/OpenSSL accept: v3, ECDSA-SHA256, CA basicConstraints,
 * keyUsage, serverAuth EKU and SAN DNS/IP. Validity dates are present but the
 * firmware deliberately ignores the clock (no RTC/SNTP), so rotation mitigates
 * expiry instead of revocation.
 */

export interface TlsMaterial {
	tlsDir: string;
	caPem: string;
	caKeyPem: string;
	standbyCaPem: string;
	standbyKeyPem: string;
	crossCaPem: string;
	leafPem: string;
	leafKeyPem: string;
	/** leaf + active CA + cross/standby CA, deduplicated, for the TLS listener. */
	chainPem: string;
	fingerprint: string;
	leafFingerprint: string;
	sans: { dns: string[]; ips: string[] };
	leafNotAfter: Date;
}

export interface TlsHostConfig {
	hostname: string;
	mdnsHostname: string;
}

const materialLocks = new Map<string, Promise<TlsMaterial>>();

const OID_ECDSA_SHA256 = "1.2.840.10045.4.3.2";
const OID_COMMON_NAME = "2.5.4.3";
const OID_BASIC_CONSTRAINTS = "2.5.29.19";
const OID_KEY_USAGE = "2.5.29.15";
const OID_EXT_KEY_USAGE = "2.5.29.37";
const OID_SERVER_AUTH = "1.3.6.1.5.5.7.3.1";
const OID_SAN = "2.5.29.17";
const OID_SKI = "2.5.29.14";
const OID_AKI = "2.5.29.35";

function lenBytes(len: number): Uint8Array {
	if (len < 0x80) return new Uint8Array([len]);
	const bytes: number[] = [];
	let value = len;
	while (value > 0) {
		bytes.unshift(value & 0xff);
		value >>= 8;
	}
	return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, content: Uint8Array): Uint8Array {
	const header = new Uint8Array([tag, ...lenBytes(content.length)]);
	const out = new Uint8Array(header.length + content.length);
	out.set(header);
	out.set(content, header.length);
	return out;
}

function cat(...parts: Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, p) => sum + p.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

const seq = (...parts: Uint8Array[]) => tlv(0x30, cat(...parts));
const set = (...parts: Uint8Array[]) => tlv(0x31, cat(...parts));

function integer(bytes: Uint8Array): Uint8Array {
	let start = 0;
	while (start < bytes.length - 1 && bytes[start] === 0) start++;
	let value = bytes.subarray(start);
	if (value[0] & 0x80) value = cat(new Uint8Array([0]), value);
	return tlv(0x02, value);
}

function smallInteger(value: number): Uint8Array {
	const bytes: number[] = [];
	let v = value;
	do {
		bytes.unshift(v & 0xff);
		v >>= 8;
	} while (v > 0);
	return integer(new Uint8Array(bytes));
}

function oid(dotted: string): Uint8Array {
	const parts = dotted.split(".").map(Number);
	const bytes: number[] = [parts[0] * 40 + parts[1]];
	for (const part of parts.slice(2)) {
		const stack: number[] = [part & 0x7f];
		let value = part >> 7;
		while (value > 0) {
			stack.unshift((value & 0x7f) | 0x80);
			value >>= 7;
		}
		bytes.push(...stack);
	}
	return tlv(0x06, new Uint8Array(bytes));
}

const utf8 = (value: string) => tlv(0x0c, new TextEncoder().encode(value));
const boolean = (value: boolean) =>
	tlv(0x01, new Uint8Array([value ? 0xff : 0]));
const octet = (value: Uint8Array) => tlv(0x04, value);
const bitString = (value: Uint8Array, unused = 0) =>
	tlv(0x03, cat(new Uint8Array([unused]), value));

function utcTime(date: Date): Uint8Array {
	const iso = date.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z";
	return tlv(0x17, new TextEncoder().encode(iso));
}

function name(cn: string): Uint8Array {
	return seq(set(seq(oid(OID_COMMON_NAME), utf8(cn))));
}

function extension(oidValue: string, critical: boolean, value: Uint8Array) {
	return seq(oid(oidValue), ...(critical ? [boolean(true)] : []), octet(value));
}

function keyIdentifier(spki: Uint8Array): Uint8Array {
	return createHash("sha1")
		.update(spki.subarray(spki.length - 65))
		.digest();
}

function skiExtension(spki: Uint8Array): Uint8Array {
	return extension(OID_SKI, false, octet(keyIdentifier(spki)));
}

function akiExtension(issuerSpki: Uint8Array): Uint8Array {
	return extension(OID_AKI, false, seq(tlv(0x80, keyIdentifier(issuerSpki))));
}

function sanExtension(sans: { dns: string[]; ips: string[] }): Uint8Array {
	const names: Uint8Array[] = [];
	for (const dns of sans.dns) {
		names.push(tlv(0x82, new TextEncoder().encode(dns))); // [2] dNSName
	}
	for (const ip of sans.ips) {
		names.push(tlv(0x87, ipBytes(ip))); // [7] iPAddress
	}
	return extension(OID_SAN, false, seq(...names));
}

function ipBytes(ip: string): Uint8Array {
	if (ip.includes(":")) {
		const expanded = expandIpv6(ip);
		return new Uint8Array(expanded);
	}
	return new Uint8Array(ip.split(".").map(Number));
}

function expandIpv6(ip: string): number[] {
	const [head, tail] = ip.split("::");
	const headParts = head ? head.split(":") : [];
	const tailParts = tail ? tail.split(":") : [];
	const fill = 8 - headParts.length - tailParts.length;
	const groups = [...headParts, ...Array(fill).fill("0"), ...tailParts];
	const out: number[] = [];
	for (const group of groups) {
		const value = Number.parseInt(group || "0", 16);
		out.push((value >> 8) & 0xff, value & 0xff);
	}
	return out;
}

async function generateKey(): Promise<{
	privateKey: CryptoKey;
	pkcs8: Uint8Array;
	spki: Uint8Array;
}> {
	const pair = await crypto.subtle.generateKey(
		{ name: "ECDSA", namedCurve: "P-256" },
		true,
		["sign", "verify"],
	);
	return {
		privateKey: pair.privateKey,
		pkcs8: new Uint8Array(
			await crypto.subtle.exportKey("pkcs8", pair.privateKey),
		),
		spki: new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)),
	};
}

async function signTbs(key: CryptoKey, tbs: Uint8Array): Promise<Uint8Array> {
	return rawEcdsaToDer(
		new Uint8Array(
			await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, tbs),
		),
	);
}

interface CertInput {
	subjectCn: string;
	issuerCn: string;
	spki: Uint8Array;
	issuerSpki: Uint8Array;
	key: CryptoKey; // issuer key
	ca: boolean;
	sans?: { dns: string[]; ips: string[] };
	days: number;
}

async function makeCert(input: CertInput): Promise<string> {
	const serial = randomBytes(16);
	serial[0] &= 0x7f;
	if (serial[0] === 0) serial[0] = 1;
	const now = new Date(Date.now() - 24 * 3600 * 1000);
	const notAfter = new Date(Date.now() + input.days * 24 * 3600 * 1000);
	const alg = seq(oid(OID_ECDSA_SHA256));
	const extensions: Uint8Array[] = [
		extension(
			OID_BASIC_CONSTRAINTS,
			true,
			input.ca ? seq(boolean(true)) : seq(),
		),
		extension(
			OID_KEY_USAGE,
			true,
			bitString(
				input.ca ? new Uint8Array([0x06]) : new Uint8Array([0x80]),
				input.ca ? 1 : 7,
			),
		),
		skiExtension(input.spki),
		akiExtension(input.issuerSpki),
	];
	if (!input.ca && input.sans) {
		extensions.push(sanExtension(input.sans));
		extensions.push(
			extension(OID_EXT_KEY_USAGE, false, seq(oid(OID_SERVER_AUTH))),
		);
	}
	const tbs = seq(
		tlv(0xa0, smallInteger(2)), // version v3
		integer(serial),
		alg,
		name(input.issuerCn),
		seq(utcTime(now), utcTime(notAfter)),
		name(input.subjectCn),
		input.spki,
		tlv(0xa3, seq(...extensions)),
	);
	const signature = await signTbs(input.key, tbs);
	const cert = seq(tbs, alg, bitString(signature));
	return derToPem(cert, "CERTIFICATE");
}

function fingerprintPem(pem: string): string {
	return createHash("sha256").update(pemToDer(pem)).digest("hex");
}

export function collectSans(config: TlsHostConfig): {
	dns: string[];
	ips: string[];
} {
	const dns = new Set<string>();
	dns.add(config.hostname);
	dns.add(`${config.mdnsHostname}.local`);
	for (const [name, addresses] of Object.entries(networkInterfaces())) {
		if (isVirtualInterface(name)) continue;
		for (const address of addresses ?? []) {
			if (address.internal) continue;
			if (address.family === "IPv4") {
				dns.add(osHostname());
				break;
			}
		}
	}
	// Local CLI/tools reach the server over loopback; keep it in the SANs so
	// hostname verification works for https://127.0.0.1 and https://[::1].
	const ips = new Set<string>(["127.0.0.1", "::1"]);
	dns.add("localhost");
	for (const [name, addresses] of Object.entries(networkInterfaces())) {
		if (isVirtualInterface(name)) continue;
		for (const address of addresses ?? []) {
			if (address.internal) continue;
			if (address.family === "IPv4" || address.family === "IPv6") {
				if (address.address.startsWith("fe80:")) continue;
				ips.add(address.address);
			}
		}
	}
	return { dns: [...dns], ips: [...ips] };
}

async function writeAtomic(path: string, content: string, mode: number) {
	const temp = `${path}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
	const handle = await open(temp, "wx", mode);
	try {
		await handle.writeFile(content, "utf-8");
		await handle.sync();
	} finally {
		await handle.close();
	}
	await chmod(temp, mode);
	await rename(temp, path);
}

async function writeAtomicBytes(
	path: string,
	content: Uint8Array,
	mode: number,
): Promise<void> {
	const temp = `${path}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
	const handle = await open(temp, "wx", mode);
	try {
		await handle.writeFile(content);
		await handle.sync();
	} finally {
		await handle.close();
	}
	await chmod(temp, mode);
	await rename(temp, path);
}

async function readOrCreateKeys(
	keyPath: string,
	certPath: string,
	makeCertFn: (key: Awaited<ReturnType<typeof generateKey>>) => Promise<string>,
): Promise<{
	keyPem: string;
	certPem: string;
	key: CryptoKey;
	spki?: Uint8Array;
	created: boolean;
}> {
	// The key is authoritative: a cert without its matching key is useless.
	let keyExists = false;
	let certExists = false;
	try {
		await stat(keyPath);
		keyExists = true;
	} catch {}
	try {
		await stat(certPath);
		certExists = true;
	} catch {}
	if (keyExists !== certExists) {
		throw new Error(
			`TLS key/certificate pair is incomplete (${keyPath}, ${certPath}); restore the pair from the encrypted backup. Refusing to generate a replacement CA silently.`,
		);
	}
	if (!keyExists) {
		const generated = await generateKey();
		const certPem = await makeCertFn(generated);
		await writeAtomic(certPath, certPem, 0o644);
		await writeAtomicBytes(`${certPath}.spki`, generated.spki, 0o644);
		await writeAtomic(keyPath, derToPem(generated.pkcs8, "PRIVATE KEY"), 0o600);
		const key = await crypto.subtle.importKey(
			"pkcs8",
			generated.pkcs8,
			{ name: "ECDSA", namedCurve: "P-256" },
			false,
			["sign"],
		);
		return {
			keyPem: derToPem(generated.pkcs8, "PRIVATE KEY"),
			certPem,
			key,
			spki: generated.spki,
			created: true,
		};
	}
	const keyPem = await readFile(keyPath, "utf-8");
	const certPem = await readFile(certPath, "utf-8");
	let spki: Uint8Array;
	try {
		spki = await readFile(`${certPath}.spki`);
	} catch {
		throw new Error(
			`${certPath}.spki is missing; restore the TLS key pair from the encrypted backup`,
		);
	}
	const key = await crypto.subtle.importKey(
		"pkcs8",
		pemToDer(keyPem),
		{ name: "ECDSA", namedCurve: "P-256" },
		false,
		["sign"],
	);
	return { keyPem, certPem, key, spki, created: false };
}

function joinPemChain(...pems: string[]): string {
	const seen = new Set<string>();
	const parts: string[] = [];
	for (const pem of pems) {
		const normalized = pem.trim();
		if (!normalized || seen.has(normalized)) continue;
		seen.add(normalized);
		parts.push(normalized);
	}
	return `${parts.join("\n")}\n`;
}

export async function ensureTlsMaterial(
	dataDir: string,
	config: TlsHostConfig,
): Promise<TlsMaterial> {
	// The rotation timer and USB downloads can call concurrently; serialize
	// per DATA_DIR so a reader never mixes key/cert generations.
	const previous = materialLocks.get(dataDir) ?? Promise.resolve();
	const run = previous
		.catch(() => undefined)
		.then(() => ensureTlsMaterialUnlocked(dataDir, config));
	const tracked = run.finally(() => {
		if (materialLocks.get(dataDir) === tracked) materialLocks.delete(dataDir);
	});
	materialLocks.set(dataDir, tracked);
	return tracked;
}

async function ensureTlsMaterialUnlocked(
	dataDir: string,
	config: TlsHostConfig,
): Promise<TlsMaterial> {
	const tlsDir = join(dataDir, "tls");
	await mkdir(tlsDir, { recursive: true, mode: 0o700 });
	await chmod(tlsDir, 0o700);
	await reconcileStandbyCaExport(dataDir);
	const caKeyPath = join(tlsDir, "ca-key.pem");
	const caPath = join(tlsDir, "ca.pem");
	const standbyKeyPath = join(tlsDir, "ca-standby-key.pem");
	const standbyPath = join(tlsDir, "ca-standby.pem");
	const crossPath = join(tlsDir, "ca-standby-cross.pem");
	const leafKeyPath = join(tlsDir, "server-key.pem");
	const leafPath = join(tlsDir, "server.pem");
	const leafMetaPath = join(tlsDir, "server.json");
	const sans = collectSans(config);

	const ca = await readOrCreateKeys(caKeyPath, caPath, async (generated) => {
		return makeCert({
			subjectCn: "DeviceSDK CA",
			issuerCn: "DeviceSDK CA",
			spki: generated.spki,
			issuerSpki: generated.spki,
			key: generated.privateKey,
			ca: true,
			days: 3650,
		});
	});
	const standbyKeyExists = !(await fileMissing(standbyKeyPath));
	const standbyCertExists = !(await fileMissing(standbyPath));
	let standby: {
		keyPem: string;
		certPem: string;
		key: CryptoKey;
		spki?: Uint8Array;
		created: boolean;
	};
	if (standbyCertExists && !standbyKeyExists) {
		// Expected only after a confirmed export: the public half and its SPKI
		// remain. A missing key without the marker is a partial/corrupt state.
		if (await fileMissing(join(tlsDir, "ca-standby.exported"))) {
			throw new Error(
				"standby CA private key is missing without an export marker; restore the key pair from the encrypted backup",
			);
		}
		const certPem = await readFile(standbyPath, "utf-8");
		let spki: Uint8Array;
		try {
			spki = await readFile(`${standbyPath}.spki`);
		} catch {
			throw new Error(
				"standby CA public key is missing after export; restore it from the encrypted backup",
			);
		}
		standby = { keyPem: "", certPem, key: ca.key, spki, created: false };
	} else {
		standby = await readOrCreateKeys(
			standbyKeyPath,
			standbyPath,
			async (generated) =>
				makeCert({
					subjectCn: "DeviceSDK Standby CA",
					issuerCn: "DeviceSDK Standby CA",
					spki: generated.spki,
					issuerSpki: generated.spki,
					key: generated.privateKey,
					ca: true,
					days: 3650,
				}),
		);
	}
	if (standby.created && standby.spki) {
		const cross = await makeCert({
			subjectCn: "DeviceSDK Standby CA",
			issuerCn: "DeviceSDK CA",
			spki: standby.spki,
			issuerSpki: ca.spki as Uint8Array,
			key: ca.key,
			ca: true,
			days: 3650,
		});
		await writeAtomic(crossPath, cross, 0o644);
	} else if (await fileMissing(crossPath)) {
		// A pre-existing standby key without a cross cert cannot be reissued
		// without its SPKI; the self-signed standby remains usable.
		await writeAtomic(crossPath, standby.certPem, 0o644);
	}

	const leafKeyPem = await readFile(leafKeyPath, "utf-8").catch(() => null);
	const leafPem = await readFile(leafPath, "utf-8").catch(() => null);
	let leafNotAfter = new Date(0);
	let useLeaf = false;
	if (leafKeyPem && leafPem) {
		// Regenerate if the SANs changed or the leaf is inside 30 days. The
		// metadata file avoids parsing validity out of DER here.
		try {
			const meta = JSON.parse(await readFile(leafMetaPath, "utf-8")) as {
				not_after?: string;
				sans?: { dns?: string[]; ips?: string[] };
			};
			const metaSans = {
				dns: meta.sans?.dns ?? [],
				ips: meta.sans?.ips ?? [],
			};
			const sameSans = JSON.stringify(metaSans) === JSON.stringify(sans);
			const notAfter = meta.not_after ? new Date(meta.not_after) : new Date(0);
			leafNotAfter = notAfter;
			useLeaf =
				sameSans && notAfter.getTime() - Date.now() > 30 * 24 * 3600 * 1000;
		} catch {
			useLeaf = false;
		}
	}
	let leafKey = leafKeyPem;
	let leaf = leafPem;
	if (!useLeaf || !leafKey || !leaf) {
		const generated = await generateKey();
		leaf = await makeCert({
			subjectCn: config.hostname,
			issuerCn: "DeviceSDK CA",
			spki: generated.spki,
			issuerSpki: ca.spki as Uint8Array,
			key: ca.key,
			ca: false,
			sans,
			days: 90,
		});
		leafKey = derToPem(generated.pkcs8, "PRIVATE KEY");
		await writeAtomic(leafPath, leaf, 0o644);
		await writeAtomic(leafKeyPath, leafKey, 0o600);
		leafNotAfter = new Date(Date.now() + 90 * 24 * 3600 * 1000);
		await writeAtomic(
			leafMetaPath,
			JSON.stringify({ not_after: leafNotAfter.toISOString(), sans }),
			0o644,
		);
	}

	const crossCaPem = await readFile(crossPath, "utf-8");
	return {
		tlsDir,
		caPem: ca.certPem,
		caKeyPem: ca.keyPem,
		standbyCaPem: standby.certPem,
		standbyKeyPem: standby.keyPem,
		crossCaPem,
		leafPem: leaf,
		leafKeyPem: leafKey,
		// Devices only need the leaf + active CA. The standby/cross certs stay
		// on disk for a future CA rotation; sending them costs heap on the
		// constrained TLS clients (measured ~2-3 KB with all four).
		chainPem: joinPemChain(leaf, ca.certPem),
		fingerprint: fingerprintPem(ca.certPem),
		leafFingerprint: fingerprintPem(leaf),
		sans,
		leafNotAfter,
	};
}

export async function readTlsMaterial(dataDir: string): Promise<TlsMaterial> {
	const tlsDir = join(dataDir, "tls");
	const read = async (name: string) => readFile(join(tlsDir, name), "utf-8");
	const caPem = await read("ca.pem");
	const leafPem = await read("server.pem");
	const meta = JSON.parse(await read("server.json")) as {
		not_after?: string;
		sans?: { dns?: string[]; ips?: string[] };
	};
	const standbyCaPem = await read("ca-standby.pem");
	const crossCaPem = await read("ca-standby-cross.pem");
	return {
		tlsDir,
		caPem,
		caKeyPem: "",
		standbyCaPem,
		standbyKeyPem: "",
		crossCaPem,
		leafPem,
		leafKeyPem: "",
		chainPem: joinPemChain(leafPem, caPem),
		fingerprint: fingerprintPem(caPem),
		leafFingerprint: fingerprintPem(leafPem),
		sans: {
			dns: meta.sans?.dns ?? [],
			ips: meta.sans?.ips ?? [],
		},
		leafNotAfter: new Date(meta.not_after ?? 0),
	};
}

async function fileMissing(path: string): Promise<boolean> {
	try {
		await stat(path);
		return false;
	} catch {
		return true;
	}
}

/** CA DER slots for the trust block: pinned operator CA, or active+standby. */
export function validatePinnedCa(pem: string): Uint8Array {
	const blocks = pem.match(/-----BEGIN CERTIFICATE-----/g) ?? [];
	if (blocks.length !== 1) {
		throw new Error(
			`TLS_PINNED_CA_FILE must contain exactly one CA certificate (found ${blocks.length})`,
		);
	}
	let cert: X509Certificate;
	try {
		cert = new X509Certificate(pem);
	} catch {
		throw new Error("TLS_PINNED_CA_FILE is not a valid PEM certificate");
	}
	if (!cert.ca) throw new Error("TLS_PINNED_CA_FILE must be a CA certificate");
	const key = cert.publicKey;
	if (key.asymmetricKeyType !== "ec") {
		throw new Error("TLS_PINNED_CA_FILE must use an EC P-256 key");
	}
	const details = key.asymmetricKeyDetails as
		| { namedCurve?: string }
		| undefined;
	if (details?.namedCurve && details.namedCurve !== "prime256v1") {
		throw new Error("TLS_PINNED_CA_FILE must use P-256");
	}
	if (cert.raw.length > 1536) {
		throw new Error("TLS_PINNED_CA_FILE certificate exceeds 1536 bytes");
	}
	return new Uint8Array(cert.raw);
}

export function serverCaDers(material: TlsMaterial): Uint8Array[] {
	return [pemToDer(material.caPem), pemToDer(material.standbyCaPem)];
}

export async function trustCaDers(
	config: { tlsPinnedCaFile: string },
	material: TlsMaterial,
): Promise<Uint8Array[]> {
	const server = serverCaDers(material);
	if (config.tlsPinnedCaFile) {
		// Keep the server CAs pinned; the operator CA is an extra, replaceable
		// slot (e.g. a TLS terminator that also signs device traffic).
		return [
			...server,
			validatePinnedCa(await readFile(config.tlsPinnedCaFile, "utf-8")),
		];
	}
	return server;
}

export interface EncryptedStandbyCa {
	format: 1;
	type: "tls_standby_ca_key";
	key_id: string;
	kdf: "scrypt";
	salt: string;
	iv: string;
	tag: string;
	ciphertext: string;
}

interface PendingStandbyCa {
	keyId: string;
	plaintextSha256: string;
	createdAt: number;
	attempts: number;
}

const pendingStandbyCa = new Map<string, PendingStandbyCa>();
const STANDBY_CA_TTL = 15 * 60 * 1000;
const STANDBY_CA_ATTEMPTS = 5;

export async function exportStandbyCa(
	dataDir: string,
	passphrase: string,
): Promise<EncryptedStandbyCa> {
	const keyPath = join(dataDir, "tls", "ca-standby-key.pem");
	const certPath = join(dataDir, "tls", "ca-standby.pem");
	const keyPem = await readFile(keyPath, "utf-8");
	const certPem = await readFile(certPath, "utf-8");
	const salt = randomBytes(16);
	const iv = randomBytes(12);
	const key = (await promisify(scrypt)(passphrase, salt, 32)) as Buffer;
	const cipher = (await import("node:crypto")).createCipheriv(
		"aes-256-gcm",
		key,
		iv,
	);
	const ciphertext = Buffer.concat([
		cipher.update(Buffer.from(keyPem, "utf-8")),
		cipher.final(),
	]);
	const keyId = createHash("sha256").update(pemToDer(certPem)).digest("hex");
	const exported: EncryptedStandbyCa = {
		format: 1,
		type: "tls_standby_ca_key",
		key_id: keyId,
		kdf: "scrypt",
		salt: salt.toString("base64"),
		iv: iv.toString("base64"),
		tag: cipher.getAuthTag().toString("base64"),
		ciphertext: ciphertext.toString("base64"),
	};
	pendingStandbyCa.set(dataDir, {
		keyId,
		plaintextSha256: createHash("sha256").update(keyPem).digest("hex"),
		createdAt: Date.now(),
		attempts: 0,
	});
	return exported;
}

export async function confirmStandbyCa(
	dataDir: string,
	keyId: string,
	plaintextSha256: string,
): Promise<void> {
	const pending = pendingStandbyCa.get(dataDir);
	if (!pending) {
		throw new StandbyConfirmError(
			"no_pending",
			"no pending standby CA export; run export again",
		);
	}
	if (Date.now() - pending.createdAt > STANDBY_CA_TTL) {
		pendingStandbyCa.delete(dataDir);
		throw new StandbyConfirmError(
			"expired",
			"standby CA export expired; run export again",
		);
	}
	if (pending.attempts >= STANDBY_CA_ATTEMPTS) {
		pendingStandbyCa.delete(dataDir);
		throw new StandbyConfirmError(
			"locked",
			"too many failed standby CA confirmations; run export again",
		);
	}
	if (pending.keyId !== keyId || pending.plaintextSha256 !== plaintextSha256) {
		pending.attempts++;
		throw new StandbyConfirmError(
			"mismatch",
			"standby CA confirmation proof does not match",
		);
	}
	const marker = join(dataDir, "tls", "ca-standby.exported");
	await writeAtomic(
		marker,
		JSON.stringify({ key_id: keyId, exported_at: Date.now() }),
		0o600,
	);
	await rm(join(dataDir, "tls", "ca-standby-key.pem"), { force: true });
	pendingStandbyCa.delete(dataDir);
}

export async function reconcileStandbyCaExport(dataDir: string): Promise<void> {
	const marker = join(dataDir, "tls", "ca-standby.exported");
	const key = join(dataDir, "tls", "ca-standby-key.pem");
	try {
		await stat(marker);
		await stat(key);
		logger.warn("Completing interrupted standby CA export");
		await rm(key, { force: true });
	} catch {
		/* no interrupted export */
	}
}
