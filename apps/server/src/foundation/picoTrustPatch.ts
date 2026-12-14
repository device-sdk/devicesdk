/**
 * Pico UF2 pinned-CA patch (plans/017 P4).
 *
 * The Pico image carries two inert 2 KiB slots marked `PICO-CA0`/`PICO-CA1`.
 * UF2 data bytes are split across 512-byte blocks (256-byte payloads with
 * headers), so the patch maps each target address back to its file offset and
 * writes the two CA PEMs there. An unpatched image keeps the inert marker and
 * fails the TLS handshake instead of trusting a public root.
 */

const UF2_MAGIC0 = 0x0a324655;
const UF2_MAGIC1 = 0x9e5d5157;
const UF2_BLOCK = 512;
const UF2_PAYLOAD = 256;
const SLOT = 2048;
const MARKERS = [Buffer.from("PICO-CA0\n"), Buffer.from("PICO-CA1\n")];

interface Uf2Map {
	offsetFor: Map<number, number>;
}

function addressMap(bytes: Uint8Array): Uf2Map | null {
	const view = new DataView(bytes.buffer, bytes.byteOffset);
	const offsetFor = new Map<number, number>();
	for (let base = 0; base + UF2_BLOCK <= bytes.length; base += UF2_BLOCK) {
		if (
			view.getUint32(base, true) !== UF2_MAGIC0 ||
			view.getUint32(base + 4, true) !== UF2_MAGIC1
		) {
			return null;
		}
		const payloadSize = view.getUint32(base + 16, true);
		const target = view.getUint32(base + 12, true);
		if (payloadSize > UF2_PAYLOAD) return null;
		for (let i = 0; i < payloadSize; i++) {
			offsetFor.set(target + i, base + 32 + i);
		}
	}
	return { offsetFor };
}

function findMarker(
	bytes: Uint8Array,
	map: Uf2Map,
	marker: Buffer,
): number | null {
	const addresses = [...map.offsetFor.keys()].sort((a, b) => a - b);
	return (
		addresses.find((address) => {
			for (let i = 0; i < marker.length; i++) {
				const offset = map.offsetFor.get(address + i);
				if (offset === undefined || bytes[offset] !== marker[i]) return false;
			}
			return true;
		}) ?? null
	);
}

export function patchPicoTrustBlock(
	bytes: Uint8Array,
	pems: string[],
): boolean {
	if (pems.length !== 2) throw new Error("Pico needs exactly two CA PEMs");
	const map = addressMap(bytes);
	if (!map) return false;
	const starts: number[] = [];
	for (const marker of MARKERS) {
		const found = findMarker(bytes, map, marker);
		if (found === null) return false;
		starts.push(found);
	}
	for (let i = 0; i < 2; i++) {
		const pem = new TextEncoder().encode(
			pems[i].endsWith("\n") ? pems[i] : `${pems[i]}\n`,
		);
		if (pem.length + 1 > SLOT)
			throw new Error("CA PEM does not fit the Pico slot");
		for (let j = 0; j < SLOT; j++) {
			const offset = map.offsetFor.get(starts[i] + j);
			if (offset === undefined) throw new Error("Pico CA slot is not mapped");
			bytes[offset] = j < pem.length ? pem[j] : 0;
		}
	}
	return true;
}
