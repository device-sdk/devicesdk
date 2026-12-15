import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { chmod, open, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { logger } from "./logger";
import {
	derToPem,
	keyIdFromSpki,
	pemToDer,
	rawEcdsaToDer,
	sha256Hex,
} from "./otaCrypto";

/**
 * OTA signing keys (plans/017 D2/D5).
 *
 * Active key: `DATA_DIR/.ota-signing-key` (PKCS#8 PEM, 0600). Public keys live
 * next to it as SPKI PEM. A standby private key is generated with the active
 * one; the admin export command encrypts it with a passphrase and deletes it
 * from DATA_DIR, leaving only its public half for the initial trust doc.
 *
 * Public repo: these are runtime files, never fixtures or committed secrets.
 */

export interface OtaKeys {
	dataDir: string;
	activeKeyId: string;
	activeSpkiDer: Uint8Array;
	activePublicPem: string;
	standbyKeyId: string;
	standbySpkiDer: Uint8Array;
	standbyPublicPem: string;
	activePrivateKey: CryptoKey;
}

export interface EncryptedStandbyKey {
	format: 1;
	type: "ota_standby_key";
	key_id: string;
	kdf: "scrypt";
	salt: string;
	iv: string;
	tag: string;
	ciphertext: string;
}

const ACTIVE = ".ota-signing-key";
const ACTIVE_PUB = ".ota-signing-key.pub";
const STANDBY = ".ota-signing-key.standby";
const STANDBY_PUB = ".ota-signing-key.standby.pub";
const STANDBY_EXPORTED = ".ota-signing-key.standby.exported";

const cache = new Map<string, Promise<OtaKeys>>();

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

async function writeAtomic(
	path: string,
	content: string,
	mode: number,
): Promise<void> {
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

async function assertPrivateFile(path: string): Promise<void> {
	const info = await stat(path);
	if ((info.mode & 0o077) !== 0) {
		throw new Error(
			`${path} must be mode 0600 (found ${(info.mode & 0o777).toString(8)}); restore the file from the encrypted backup`,
		);
	}
	const uid = process.getuid?.();
	if (uid !== undefined && info.uid !== uid) {
		throw new Error(
			`${path} is owned by uid ${info.uid}, expected ${uid}; restore it from the encrypted backup`,
		);
	}
}

async function assertDataDir(dataDir: string): Promise<void> {
	const info = await stat(dataDir);
	if ((info.mode & 0o022) !== 0) {
		throw new Error(
			`${dataDir} is group/world writable (mode ${(info.mode & 0o777).toString(8)}); chmod 700 it before starting`,
		);
	}
}

async function writePair(
	privatePath: string,
	publicPath: string,
	privatePem: string,
	publicPem: string,
): Promise<void> {
	// Public first: a crash before the private rename leaves no key, and the
	// next boot generates a fresh pair instead of trusting a partial file.
	await writeAtomic(publicPath, publicPem, 0o644);
	await writeAtomic(privatePath, privatePem, 0o600);
}

async function generatePair(): Promise<{
	privatePem: string;
	spkiDer: Uint8Array;
	publicPem: string;
	privateKey: CryptoKey;
}> {
	const pair = await crypto.subtle.generateKey(
		{ name: "ECDSA", namedCurve: "P-256" },
		true,
		["sign", "verify"],
	);
	const pkcs8 = new Uint8Array(
		await crypto.subtle.exportKey("pkcs8", pair.privateKey),
	);
	const spki = new Uint8Array(
		await crypto.subtle.exportKey("spki", pair.publicKey),
	);
	return {
		privatePem: derToPem(pkcs8, "PRIVATE KEY"),
		spkiDer: spki,
		publicPem: derToPem(spki, "PUBLIC KEY"),
		privateKey: pair.privateKey,
	};
}

async function importPrivate(pem: string): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"pkcs8",
		pemToDer(pem),
		{ name: "ECDSA", namedCurve: "P-256" },
		false,
		["sign"],
	);
}

async function reconcileStandbyExport(dataDir: string): Promise<void> {
	const marker = await exists(join(dataDir, STANDBY_EXPORTED));
	const privateExists = await exists(join(dataDir, STANDBY));
	if (marker && privateExists) {
		// The marker is written only after the client proved it decrypted the
		// blob; a crash between marker and rm must be completed, not treated as
		// "private still available".
		logger.warn(
			"Completing interrupted standby export: exported marker exists, removing private key",
		);
		await rm(join(dataDir, STANDBY), { force: true });
	}
}

async function loadOrCreate(dataDir: string): Promise<OtaKeys> {
	await assertDataDir(dataDir);
	await reconcileStandbyExport(dataDir);
	const activePath = join(dataDir, ACTIVE);
	const activePubPath = join(dataDir, ACTIVE_PUB);
	const standbyPath = join(dataDir, STANDBY);
	const standbyPubPath = join(dataDir, STANDBY_PUB);

	let activePrivateKey: CryptoKey;
	let activeSpkiDer: Uint8Array;
	if (await exists(activePath)) {
		await assertPrivateFile(activePath);
		activePrivateKey = await importPrivate(await readFile(activePath, "utf-8"));
		if (!(await exists(activePubPath))) {
			throw new Error(
				`${ACTIVE_PUB} is missing; restore the active key pair from the encrypted backup`,
			);
		}
		activeSpkiDer = pemToDer(await readFile(activePubPath, "utf-8"));
	} else {
		const generated = await generatePair();
		await writePair(
			activePath,
			activePubPath,
			generated.privatePem,
			generated.publicPem,
		);
		activePrivateKey = generated.privateKey;
		activeSpkiDer = generated.spkiDer;
	}

	let standbySpkiDer: Uint8Array;
	const standbyExported = await exists(join(dataDir, STANDBY_EXPORTED));
	const standbyPrivateExists = await exists(standbyPath);
	if (standbyPrivateExists) {
		await assertPrivateFile(standbyPath);
		// The public half is always written with the pair and survives the
		// private-key export; the initial trust doc still references it.
		if (!(await exists(standbyPubPath))) {
			throw new Error(
				`${STANDBY_PUB} is missing; cannot build the trust store`,
			);
		}
		standbySpkiDer = pemToDer(await readFile(standbyPubPath, "utf-8"));
	} else if (standbyExported || (await exists(standbyPubPath))) {
		standbySpkiDer = pemToDer(await readFile(standbyPubPath, "utf-8"));
	} else {
		const generated = await generatePair();
		await writePair(
			standbyPath,
			standbyPubPath,
			generated.privatePem,
			generated.publicPem,
		);
		standbySpkiDer = generated.spkiDer;
	}

	return {
		dataDir,
		activeKeyId: keyIdFromSpki(activeSpkiDer),
		activeSpkiDer,
		activePublicPem: derToPem(activeSpkiDer, "PUBLIC KEY"),
		standbyKeyId: keyIdFromSpki(standbySpkiDer),
		standbySpkiDer,
		standbyPublicPem: derToPem(standbySpkiDer, "PUBLIC KEY"),
		activePrivateKey,
	};
}

export function getOtaKeys(dataDir: string): Promise<OtaKeys> {
	let promise = cache.get(dataDir);
	if (!promise) {
		promise = loadOrCreate(dataDir);
		cache.set(dataDir, promise);
		promise.catch(() => cache.delete(dataDir));
	}
	return promise;
}

/** Clears the in-process cache (tests and key rotation). */
export function resetOtaKeyCache(): void {
	cache.clear();
}

export async function signWithActive(
	keys: OtaKeys,
	message: Uint8Array,
): Promise<Uint8Array> {
	const raw = new Uint8Array(
		await crypto.subtle.sign(
			{ name: "ECDSA", hash: "SHA-256" },
			keys.activePrivateKey,
			message,
		),
	);
	return rawEcdsaToDer(raw);
}

export interface PendingStandbyExport {
	keyId: string;
	plaintextSha256: string;
	createdAt: number;
	attempts: number;
}

const STANDBY_PENDING_TTL_MS = 15 * 60 * 1000;
const STANDBY_CONFIRM_MAX_ATTEMPTS = 5;

const pendingExports = new Map<string, PendingStandbyExport>();

export async function exportStandbyKey(
	dataDir: string,
	passphrase: string,
): Promise<EncryptedStandbyKey> {
	const keys = await getOtaKeys(dataDir);
	const standbyPath = join(dataDir, STANDBY);
	if (!(await exists(standbyPath))) {
		throw new Error("standby private key is not present (already exported)");
	}
	const pem = await readFile(standbyPath, "utf-8");
	const salt = randomBytes(16);
	const iv = randomBytes(12);
	const key = scryptSync(passphrase, salt, 32);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	const ciphertext = Buffer.concat([
		cipher.update(Buffer.from(pem, "utf-8")),
		cipher.final(),
	]);
	const tag = cipher.getAuthTag();
	const exported: EncryptedStandbyKey = {
		format: 1,
		type: "ota_standby_key",
		key_id: keys.standbyKeyId,
		kdf: "scrypt",
		salt: salt.toString("base64"),
		iv: iv.toString("base64"),
		tag: tag.toString("base64"),
		ciphertext: ciphertext.toString("base64"),
	};
	pendingExports.set(dataDir, {
		keyId: exported.key_id,
		plaintextSha256: sha256Hex(pem),
		createdAt: Date.now(),
		attempts: 0,
	});
	return exported;
}

/**
 * Second step: the client has written the blob and decrypted it. Only now we
 * persist the exported marker (atomically) and delete the private key.
 */
export class StandbyConfirmError extends Error {
	readonly code: "mismatch" | "expired" | "no_pending" | "locked";

	constructor(
		code: "mismatch" | "expired" | "no_pending" | "locked",
		message: string,
	) {
		super(message);
		this.name = "StandbyConfirmError";
		this.code = code;
	}
}

export async function confirmStandbyExport(
	dataDir: string,
	keyId: string,
	plaintextSha256: string,
): Promise<void> {
	const pending = pendingExports.get(dataDir);
	if (!pending) {
		throw new StandbyConfirmError(
			"no_pending",
			"no pending standby export; run export again",
		);
	}
	if (Date.now() - pending.createdAt > STANDBY_PENDING_TTL_MS) {
		pendingExports.delete(dataDir);
		throw new StandbyConfirmError(
			"expired",
			"standby export pending state expired; run export again",
		);
	}
	if (pending.attempts >= STANDBY_CONFIRM_MAX_ATTEMPTS) {
		pendingExports.delete(dataDir);
		throw new StandbyConfirmError(
			"locked",
			"too many failed standby confirmations; run export again",
		);
	}
	if (pending.keyId !== keyId || pending.plaintextSha256 !== plaintextSha256) {
		pending.attempts++;
		throw new StandbyConfirmError(
			"mismatch",
			"standby confirmation proof does not match the decrypted key",
		);
	}
	const standbyPath = join(dataDir, STANDBY);
	if (!(await exists(standbyPath))) {
		throw new StandbyConfirmError(
			"no_pending",
			"standby private key is already gone",
		);
	}
	await writeAtomic(
		join(dataDir, STANDBY_EXPORTED),
		JSON.stringify({ key_id: keyId, exported_at: Date.now() }),
		0o600,
	);
	await rm(standbyPath, { force: true });
	pendingExports.delete(dataDir);
}
