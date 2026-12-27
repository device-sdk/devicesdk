/**
 * Pico UF2 pinned-CA patch (plans/017 P4).
 *
 * Fixed 2 KiB inert slots `PICO-CA0`/`PICO-CA1`. UF2 blocks carry at most 476
 * data bytes after their headers; addresses are mapped per block, not byte.
 * All offsets are validated before any write. One CA (operator pin) is
 * accepted; the second slot is zero-filled.
 *
 * The slot `PICO-KEYS` (firmware 1.1.0 and later) takes the public keys that
 * sign updates: a count, and for each key its size (u16) and its DER bytes.
 */

const UF2_MAGIC0 = 0x0a324655;
const UF2_MAGIC1 = 0x9e5d5157;
const UF2_BLOCK = 512;
const UF2_MAX_PAYLOAD = 476;
const SLOT = 2048;
const MARKERS = [Buffer.from("PICO-CA0\n"), Buffer.from("PICO-CA1\n")];
const KEYS_MARKER = Buffer.from("PICO-KEYS\n");
const KEYS_SLOT = 256;
const MAX_KEYS = 2;

interface Block {
	target: number;
	payloadSize: number;
	offset: number;
}

function blocks(bytes: Uint8Array): Block[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset);
	const out: Block[] = [];
	for (let base = 0; base + UF2_BLOCK <= bytes.length; base += UF2_BLOCK) {
		if (
			view.getUint32(base, true) !== UF2_MAGIC0 ||
			view.getUint32(base + 4, true) !== UF2_MAGIC1
		) {
			throw new Error("not a UF2 image");
		}
		const payloadSize = view.getUint32(base + 16, true);
		if (payloadSize > UF2_MAX_PAYLOAD) {
			throw new Error(`UF2 payload ${payloadSize} exceeds ${UF2_MAX_PAYLOAD}`);
		}
		out.push({
			target: view.getUint32(base + 12, true),
			payloadSize,
			offset: base + 32,
		});
	}
	return out;
}

function offsetFor(block: Block, address: number): number | null {
	if (address < block.target || address >= block.target + block.payloadSize) {
		return null;
	}
	return block.offset + (address - block.target);
}

function findMarker(
	bytes: Uint8Array,
	list: Block[],
	marker: Buffer,
): number | null {
	if (list.length === 0) return null;
	const byTarget = new Map<number, Block>();
	let low = Number.POSITIVE_INFINITY;
	let high = 0;
	for (const block of list) {
		byTarget.set(block.target, block);
		low = Math.min(low, block.target);
		high = Math.max(high, block.target + block.payloadSize);
	}
	const byteAt = (address: number): number | null => {
		// Firmware UF2 blocks are 256-byte aligned; a marker crossing the
		// boundary is read from both blocks by address.
		const block = byTarget.get(address & ~255);
		if (block) {
			const offset = offsetFor(block, address);
			if (offset !== null) return bytes[offset];
		}
		// Fallback for unusual targets; only hit on the first byte mismatch.
		for (const candidate of list) {
			const offset = offsetFor(candidate, address);
			if (offset !== null) return bytes[offset];
		}
		return null;
	};
	// Markers are searched over the address space, so a marker split by the
	// 256-byte UF2 payload boundary is still found.
	for (let address = low; address + marker.length <= high; address++) {
		let match = true;
		for (let i = 0; i < marker.length; i++) {
			if (byteAt(address + i) !== marker[i]) {
				match = false;
				break;
			}
		}
		if (match) return address;
	}
	return null;
}

interface SlotWrite {
	start: number;
	size: number;
	content: Uint8Array;
}

function encodeKeys(keys: readonly Uint8Array[]): Uint8Array {
	if (keys.length > MAX_KEYS) {
		throw new Error(`Pico takes at most ${MAX_KEYS} update keys`);
	}
	return new Uint8Array([
		keys.length,
		...keys.flatMap((key) => [key.length & 0xff, key.length >> 8, ...key]),
	]);
}

export function patchPicoTrustBlock(
	bytes: Uint8Array,
	pems: string[],
	updateKeys: readonly Uint8Array[] = [],
): boolean {
	if (pems.length < 1 || pems.length > 2) {
		throw new Error("Pico needs one or two CA PEMs");
	}
	const list = blocks(bytes);
	const writes: SlotWrite[] = MARKERS.map((marker, slot) => {
		const start = findMarker(bytes, list, marker);
		if (start === null) {
			throw new Error(
				"Pico CA markers are missing: this UF2 predates pinned-CA slots and can no longer be flashed. Rebuild the Pico firmware from the current release (devicesdk flash <device> re-downloads it) and retry.",
			);
		}
		const pem = pems[slot] ?? "";
		const content = new TextEncoder().encode(
			pem === "" || pem.endsWith("\n") ? pem : `${pem}\n`,
		);
		if (content.length + 1 > SLOT) {
			throw new Error(
				`CA PEM does not fit the Pico slot (${SLOT} bytes including the terminator)`,
			);
		}
		return { start, size: SLOT, content };
	});
	const keysStart = findMarker(bytes, list, KEYS_MARKER);
	if (keysStart !== null) {
		const content = encodeKeys(updateKeys);
		if (content.length > KEYS_SLOT) {
			throw new Error(
				`The update keys do not fit the Pico slot (${KEYS_SLOT} bytes)`,
			);
		}
		writes.push({ start: keysStart, size: KEYS_SLOT, content });
	}

	// Find the place of every byte before the first write, so that a bad image
	// is not left half patched.
	const places = writes.map(({ start, size }) =>
		Array.from({ length: size }, (_, i) => {
			const block = list.find((b) => offsetFor(b, start + i) !== null);
			if (!block) {
				throw new Error(
					`The Pico slot at 0x${start.toString(16)} is not fully mapped`,
				);
			}
			return offsetFor(block, start + i) as number;
		}),
	);
	writes.forEach(({ content }, slot) => {
		places[slot]?.forEach((offset, i) => {
			bytes[offset] = content[i] ?? 0;
		});
	});
	return true;
}
