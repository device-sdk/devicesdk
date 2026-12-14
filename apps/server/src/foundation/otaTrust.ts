import type { Database } from "bun:sqlite";
import { canonicalTrustUpdate, parseTrustDocument } from "./otaCanonical";
import { type OtaKeys, signWithActive } from "./otaKeys";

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
): Promise<TrustDocumentRow> {
	const latest = db
		.query(
			"SELECT id, trust_seq, key_id, doc, signature, created_at FROM ota_trust_documents ORDER BY trust_seq DESC LIMIT 1",
		)
		.get() as TrustDocumentRow | null;
	if (latest) return latest;

	const doc = canonicalTrustUpdate({
		keyId: keys.activeKeyId,
		trustSeq: 1,
		otaKeysDer: [keys.activeSpkiDer, keys.standbySpkiDer],
		casDer: [],
	});
	const signature = Buffer.from(
		await signWithActive(keys, new TextEncoder().encode(doc)),
	).toString("hex");
	const now = Date.now();
	db.query(
		"INSERT INTO ota_trust_documents (trust_seq, key_id, doc, signature, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
	).run(1, keys.activeKeyId, doc, signature, now);
	return {
		id: 1,
		trust_seq: 1,
		key_id: keys.activeKeyId,
		doc,
		signature,
		created_at: now,
	};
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
