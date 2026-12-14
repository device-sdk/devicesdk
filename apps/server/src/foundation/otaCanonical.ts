/**
 * Canonical OTA JSON (plans/017 D2/D3c).
 *
 * Signatures cover the exact bytes, so both writer and reader must agree on
 * field order and serialization. These functions are the only place that
 * builds the strings; the firmware parser rebuilds the same canonical form
 * and compares byte-for-byte.
 */

export interface OtaManifestFields {
	keyId: string;
	target: string;
	build: number;
	minBuild: number;
	sha256: string;
	size: number;
}

export interface OtaTrustFields {
	keyId: string;
	trustSeq: number;
	otaKeysDer: Uint8Array[];
	casDer: Uint8Array[];
}

function base64(bytes: Uint8Array): string {
	return Buffer.from(bytes).toString("base64");
}

export function canonicalOtaManifest(fields: OtaManifestFields): string {
	return (
		`{"format":1,"type":"ota_manifest","key_id":"${fields.keyId}",` +
		`"target":"${fields.target}","build":${fields.build},` +
		`"min_build":${fields.minBuild},"sha256":"${fields.sha256}",` +
		`"size":${fields.size}}`
	);
}

export function canonicalTrustUpdate(fields: OtaTrustFields): string {
	const keys = JSON.stringify(fields.otaKeysDer.map(base64));
	const cas = JSON.stringify(fields.casDer.map(base64));
	return (
		`{"format":1,"type":"trust_update","key_id":"${fields.keyId}",` +
		`"trust_seq":${fields.trustSeq},"ota_keys":${keys},"cas":${cas}}`
	);
}

export function parseTrustDocument(doc: string): {
	key_id: string;
	trust_seq: number;
	ota_keys: string[];
	cas: string[];
} {
	const parsed = JSON.parse(doc) as Record<string, unknown>;
	if (
		parsed.format !== 1 ||
		parsed.type !== "trust_update" ||
		typeof parsed.key_id !== "string" ||
		typeof parsed.trust_seq !== "number" ||
		!Array.isArray(parsed.ota_keys) ||
		!Array.isArray(parsed.cas)
	) {
		throw new Error("invalid trust_update document");
	}
	return {
		key_id: parsed.key_id,
		trust_seq: parsed.trust_seq,
		ota_keys: parsed.ota_keys.filter(
			(entry): entry is string => typeof entry === "string",
		),
		cas: parsed.cas.filter(
			(entry): entry is string => typeof entry === "string",
		),
	};
}
