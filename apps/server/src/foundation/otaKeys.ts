import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { chmod, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { derToPem, keyIdFromSpki, pemToDer, rawEcdsaToDer } from "./otaCrypto";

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

async function writePrivate(path: string, pem: string): Promise<void> {
	await writeFile(path, pem, { mode: 0o600 });
	await chmod(path, 0o600);
}

async function writePublic(path: string, pem: string): Promise<void> {
	await writeFile(path, pem, { mode: 0o644 });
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
		true,
		["sign"],
	);
}

async function loadOrCreate(dataDir: string): Promise<OtaKeys> {
	const activePath = join(dataDir, ACTIVE);
	const activePubPath = join(dataDir, ACTIVE_PUB);
	const standbyPath = join(dataDir, STANDBY);
	const standbyPubPath = join(dataDir, STANDBY_PUB);

	let activePrivateKey: CryptoKey;
	let activeSpkiDer: Uint8Array;
	if (await exists(activePath)) {
		activePrivateKey = await importPrivate(await readFile(activePath, "utf-8"));
		if (!(await exists(activePubPath))) {
			throw new Error(
				`${ACTIVE_PUB} is missing; restore it with the backup or remove ${ACTIVE} and start again`,
			);
		}
		activeSpkiDer = pemToDer(await readFile(activePubPath, "utf-8"));
	} else {
		const generated = await generatePair();
		await writePrivate(activePath, generated.privatePem);
		await writePublic(activePubPath, generated.publicPem);
		activePrivateKey = generated.privateKey;
		activeSpkiDer = generated.spkiDer;
	}

	let standbySpkiDer: Uint8Array;
	const standbyExported = await exists(join(dataDir, STANDBY_EXPORTED));
	const standbyPrivateExists = await exists(standbyPath);
	if (standbyPrivateExists || standbyExported) {
		// The public half is always written with the pair and survives the
		// private-key export; the initial trust doc still references it.
		if (!(await exists(standbyPubPath))) {
			throw new Error(
				`${STANDBY_PUB} is missing; cannot build the trust store`,
			);
		}
		standbySpkiDer = pemToDer(await readFile(standbyPubPath, "utf-8"));
	} else if (await exists(standbyPubPath)) {
		standbySpkiDer = pemToDer(await readFile(standbyPubPath, "utf-8"));
	} else {
		const generated = await generatePair();
		await writePrivate(standbyPath, generated.privatePem);
		await writePublic(standbyPubPath, generated.publicPem);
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
	await rm(standbyPath, { force: true });
	await writeFile(
		join(dataDir, STANDBY_EXPORTED),
		JSON.stringify({ key_id: keys.standbyKeyId, exported_at: Date.now() }),
		{ mode: 0o600 },
	);
	return exported;
}
