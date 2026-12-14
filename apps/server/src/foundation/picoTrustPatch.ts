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
	for (const block of list) {
		for (let i = 0; i + marker.length <= block.payloadSize; i++) {
			let match = true;
			for (let j = 0; j < marker.length; j++) {
				if (bytes[block.offset + i + j] !== marker[j]) {
					match = false;
					break;
				}
			}
			if (match) return block.target + i;
		}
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
				"Pico CA marker not found; refusing to serve an inert image",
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
	for (let slot = 0; slot < 2; slot++) {
		const encoded =
			slot < pems.length
				? new TextEncoder().encode(
						pems[slot].endsWith("\n") ? pems[slot] : `${pems[slot]}\n`,
					)
				: new Uint8Array(0);
		if (encoded.length + 1 > SLOT) {
			throw new Error("CA PEM does not fit the Pico slot");
		}
		for (let i = 0; i < SLOT; i++) {
			const address = starts[slot] + i;
			const block = list.find((b) => offsetFor(b, address) !== null) as Block;
			bytes[offsetFor(block, address) as number] =
				i < encoded.length ? encoded[i] : 0;
		}
	}
	return true;
}
