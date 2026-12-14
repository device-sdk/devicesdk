import { createHash } from "node:crypto";

/** DER/PEM and ECDSA helpers shared by OTA signing and the tests. */

export function sha256Hex(data: Uint8Array | string): string {
	return createHash("sha256").update(data).digest("hex");
}

export function keyIdFromSpki(spkiDer: Uint8Array): string {
	return sha256Hex(spkiDer).slice(0, 16);
}

export function pemToDer(pem: string): Uint8Array {
	const base64 = pem
		.replace(/-----BEGIN [^-]+-----/g, "")
		.replace(/-----END [^-]+-----/g, "")
		.replace(/\s+/g, "");
	return new Uint8Array(Buffer.from(base64, "base64"));
}

export function derToPem(der: Uint8Array, label: string): string {
	const base64 = Buffer.from(der).toString("base64");
	const lines = base64.match(/.{1,64}/g) ?? [base64];
	return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

function derInteger(bytes: Uint8Array): Uint8Array {
	let start = 0;
	while (start < bytes.length - 1 && bytes[start] === 0) start++;
	let body = bytes.subarray(start);
	if (body[0] & 0x80) {
		body = new Uint8Array([0, ...body]);
	}
	const out = new Uint8Array(2 + body.length);
	out[0] = 0x02;
	out[1] = body.length;
	out.set(body, 2);
	return out;
}

/**
 * WebCrypto ECDSA returns r||s (64 bytes for P-256); the firmware and the
 * manifest contract use DER (<=72 bytes). Convert without accepting invalid
 * lengths: a wrong signature must fail, not be silently truncated.
 */
export function rawEcdsaToDer(raw: Uint8Array): Uint8Array {
	if (raw.length !== 64) {
		throw new Error(
			`ECDSA P-256 signature must be 64 bytes, got ${raw.length}`,
		);
	}
	const r = derInteger(raw.subarray(0, 32));
	const s = derInteger(raw.subarray(32));
	const out = new Uint8Array(2 + r.length + s.length);
	out[0] = 0x30;
	out[1] = out.length - 2;
	out.set(r, 2);
	out.set(s, 2 + r.length);
	return out;
}

export function derEcdsaToRaw(der: Uint8Array): Uint8Array {
	if (der.length < 8 || der.length > 72)
		throw new Error("invalid DER signature length");
	if (der[0] !== 0x30) throw new Error("invalid DER sequence");
	if (der[1] !== der.length - 2) throw new Error("invalid DER sequence length");
	const out = new Uint8Array(64);
	let off = 2;
	for (let part = 0; part < 2; part++) {
		if (off + 2 > der.length || der[off] !== 0x02) {
			throw new Error("invalid DER integer");
		}
		const len = der[off + 1];
		if (len === 0 || off + 2 + len > der.length) {
			throw new Error("invalid DER integer length");
		}
		let value = der.subarray(off + 2, off + 2 + len);
		if (value[0] & 0x80) throw new Error("negative DER integer");
		if (value.length > 1 && value[0] === 0 && !(value[1] & 0x80)) {
			throw new Error("non-minimal DER integer");
		}
		if (value.length > 33) throw new Error("DER integer too large");
		if (value.length === 33) {
			if (value[0] !== 0) throw new Error("invalid DER integer padding");
			value = value.subarray(1);
		}
		if (value.length > 32 || value.every((byte) => byte === 0)) {
			throw new Error("invalid DER integer value");
		}
		out.set(value, part * 32 + (32 - value.length));
		off += 2 + len;
	}
	if (off !== der.length) throw new Error("trailing DER bytes");
	return out;
}
