import type { Database } from "bun:sqlite";
import { canonicalTrustUpdate, parseTrustDocument } from "./otaCanonical";
import { getOtaKeys, type OtaKeys, signWithActive } from "./otaKeys";

/** Initial trust store and history replay (plans/017 D3c/P2). */

export interface TrustDocumentRow {
	id: number;
	trust_seq: number;
	key_id: string;
	doc: string;
	signature: string;
	created_at: number;
}

export interface TrustState {
	trust_seq: number;
	key_id: string;
	doc: string;
	signature: string;
	otaKeysDer: Uint8Array[];
	casDer: Uint8Array[];
}

export async function ensureInitialTrust(
	db: Database,
	keys: OtaKeys,
	casDer: Uint8Array[] = [],
): Promise<TrustDocumentRow> {
	const latest = latestTrustRow(db);
	if (latest) return latest;
	const doc = canonicalTrustUpdate({
		keyId: keys.activeKeyId,
		trustSeq: 1,
		otaKeysDer: [keys.activeSpkiDer, keys.standbySpkiDer],
		casDer,
	});
	const signature = Buffer.from(
		await signWithActive(keys, new TextEncoder().encode(doc)),
	).toString("hex");
	const now = Date.now();
	db.query(
		"INSERT INTO ota_trust_documents (trust_seq, key_id, doc, signature, created_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(trust_seq) DO NOTHING",
	).run(1, keys.activeKeyId, doc, signature, now);
	const row = latestTrustRow(db);
	if (!row) throw new Error("initial trust document insert did not persist");
	return row;
}

export class OtaUnavailableError extends Error {
	readonly code = "ota_unavailable";

	constructor(message: string) {
		super(message);
		this.name = "OtaUnavailableError";
	}
}

export function trustKeyProblem(
	row: TrustDocumentRow,
	state: { ota_keys: string[] },
	keys: OtaKeys,
): string | null {
	const activeBase64 = Buffer.from(keys.activeSpkiDer).toString("base64");
	if (state.ota_keys.includes(activeBase64)) return null;
	return (
		`active OTA key ${keys.activeKeyId} is not in the latest trust document ` +
		`(trust_seq ${row.trust_seq}). OTA signing/installation is disabled until you restore ` +
		`the matching .ota-signing-key from the encrypted backup/standby, or publish a ` +
		`trust_update that includes this key (rotation is a later phase).`
	);
}

/** Returns a recovery message when OTA must be refused, or null when healthy. */
export async function otaUnavailableReason(
	db: Database,
	dataDir: string,
): Promise<string | null> {
	const keys = await getOtaKeys(dataDir);
	const row = latestTrustRow(db) ?? (await ensureInitialTrust(db, keys));
	return trustKeyProblem(row, parseTrustDocument(row.doc), keys);
}

/**
 * P2 servers started without CAs. When TLS material appears, append a signed
 * trust_update (new trust_seq) carrying the active/standby CA DERs so USB
 * downloads can provision CA slots without rewriting older history.
 */
export async function ensureTlsCasInTrust(
	db: Database,
	keys: OtaKeys,
	casDer: Uint8Array[],
	serverCasDer: Uint8Array[] = [],
): Promise<TrustDocumentRow> {
	const latest =
		latestTrustRow(db) ?? (await ensureInitialTrust(db, keys, casDer));
	if (casDer.length === 0) return latest;
	const parsed = parseTrustDocument(latest.doc);
	const wanted = casDer.map((der) => Buffer.from(der).toString("base64"));
	if (wanted.every((value) => parsed.cas.includes(value))) return latest;
	// Never drop a server CA that is already pinned. The operator CA is
	// replaceable: changing TLS_PINNED_CA_FILE replaces the previous operator
	// slot instead of exceeding the three-slot trust document.
	let merged = [...new Set([...parsed.cas, ...wanted])];
	if (merged.length > 3 && serverCasDer.length > 0) {
		const serverSet = new Set(
			serverCasDer.map((der) => Buffer.from(der).toString("base64")),
		);
		merged = merged.filter(
			(value) => serverSet.has(value) || wanted.includes(value),
		);
	}
	if (merged.length > 3) {
		throw new Error(
			"trust store would exceed 3 CA slots; remove a CA through an explicit rotation first",
		);
	}
	const doc = canonicalTrustUpdate({
		keyId: keys.activeKeyId,
		trustSeq: latest.trust_seq + 1,
		otaKeysDer: parsed.ota_keys.map(
			(value) => new Uint8Array(Buffer.from(value, "base64")),
		),
		casDer: merged.map((value) => new Uint8Array(Buffer.from(value, "base64"))),
	});
	const signature = Buffer.from(
		await signWithActive(keys, new TextEncoder().encode(doc)),
	).toString("hex");
	const now = Date.now();
	db.query(
		"INSERT INTO ota_trust_documents (trust_seq, key_id, doc, signature, created_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(trust_seq) DO NOTHING",
	).run(latest.trust_seq + 1, keys.activeKeyId, doc, signature, now);
	return latestTrustRow(db) ?? latest;
}

/** Startup helper: a corrupt trust must not abort the server. */
export async function safeEnsureTlsCasInTrust(
	db: Database,
	keys: OtaKeys,
	casDer: Uint8Array[],
	serverCasDer: Uint8Array[],
	onError: (error: unknown) => void,
): Promise<TrustDocumentRow | null> {
	try {
		return await ensureTlsCasInTrust(db, keys, casDer, serverCasDer);
	} catch (error) {
		onError(error);
		return null;
	}
}

export function latestTrustRow(db: Database): TrustDocumentRow | null {
	return (
		(db
			.query(
				"SELECT id, trust_seq, key_id, doc, signature, created_at FROM ota_trust_documents ORDER BY trust_seq DESC LIMIT 1",
			)
			.get() as TrustDocumentRow | null) ?? null
	);
}

export async function currentTrustState(
	db: Database,
	keys: OtaKeys,
): Promise<TrustState> {
	const row = latestTrustRow(db) ?? (await ensureInitialTrust(db, keys));
	const parsed = parseTrustDocument(row.doc);
	const problem = trustKeyProblem(row, parsed, keys);
	if (problem) throw new OtaUnavailableError(problem);
	return {
		trust_seq: row.trust_seq,
		key_id: row.key_id,
		doc: row.doc,
		signature: row.signature,
		otaKeysDer: parsed.ota_keys.map(
			(value) => new Uint8Array(Buffer.from(value, "base64")),
		),
		casDer: parsed.cas.map(
			(value) => new Uint8Array(Buffer.from(value, "base64")),
		),
	};
}

export function listTrustDocuments(db: Database): TrustDocumentRow[] {
	return db
		.query(
			"SELECT id, trust_seq, key_id, doc, signature, created_at FROM ota_trust_documents ORDER BY trust_seq ASC",
		)
		.all() as TrustDocumentRow[];
}
