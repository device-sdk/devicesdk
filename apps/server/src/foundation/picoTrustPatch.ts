/**
 * Pico UF2 pinned-CA patch (plans/017 P4).
 *
 * Fixed 2 KiB inert slots `PICO-CA0`/`PICO-CA1`. UF2 blocks carry at most 476
 * data bytes after their headers; addresses are mapped per block, not byte.
 * All offsets are validated before any write. One CA (operator pin) is
 * accepted; the second slot is zero-filled.
 */

const UF2_MAGIC0 = 0x0a324655;
const UF2_MAGIC1 = 0x9e5d5157;
const UF2_BLOCK = 512;
const UF2_MAX_PAYLOAD = 476;
const SLOT = 2048;
const MARKERS = [Buffer.from("PICO-CA0\n"), Buffer.from("PICO-CA1\n")];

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

export function patchPicoTrustBlock(
	bytes: Uint8Array,
	pems: string[],
): boolean {
	if (pems.length < 1 || pems.length > 2) {
		throw new Error("Pico needs one or two CA PEMs");
	}
	const list = blocks(bytes);
	const starts: number[] = [];
	for (const marker of MARKERS) {
		const found = findMarker(bytes, list, marker);
		if (found === null) {
			throw new Error(
				"Pico CA markers are missing: this UF2 predates pinned-CA slots and can no longer be flashed. Rebuild the Pico firmware from the current release (devicesdk flash <device> re-downloads it) and retry.",
			);
		}
		starts.push(found);
	}
	// Validate every target offset before writing anything.
	for (let slot = 0; slot < 2; slot++) {
		for (let i = 0; i < SLOT; i++) {
			if (list.some((block) => offsetFor(block, starts[slot] + i) !== null)) {
				continue;
			}
			throw new Error(
				`Pico CA slot ${slot} is not fully mapped at offset ${i}`,
			);
		}
	}
	const encodedSlots = [0, 1].map((slot) =>
		slot < pems.length
			? new TextEncoder().encode(
					pems[slot].endsWith("\n") ? pems[slot] : `${pems[slot]}\n`,
				)
			: new Uint8Array(0),
	);
	// Validate both PEMs before touching the image: a too-large second CA must
	// not leave slot 0 half patched.
	for (const encoded of encodedSlots) {
		if (encoded.length + 1 > SLOT) {
			throw new Error(
				`CA PEM does not fit the Pico slot (${SLOT} bytes including the terminator)`,
			);
		}
	}
	for (let slot = 0; slot < 2; slot++) {
		const encoded = encodedSlots[slot];
		for (let i = 0; i < SLOT; i++) {
			const address = starts[slot] + i;
			const block = list.find((b) => offsetFor(b, address) !== null) as Block;
			bytes[offsetFor(block, address) as number] =
				i < encoded.length ? encoded[i] : 0;
		}
	}
	return true;
}
