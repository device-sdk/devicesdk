/**
 * Which register of a 32-bit value comes first: the one with the high half
 * (`"high-first"`, the most common) or with the low half.
 */
export type WordOrder = "high-first" | "low-first";

function pair(registers: number[], index: number, order: WordOrder): DataView {
	const first = registers[index];
	const second = registers[index + 1];
	if (first === undefined || second === undefined) {
		throw new RangeError(
			`A 32-bit value needs the registers ${index} and ${index + 1}, and there are ${registers.length}`,
		);
	}
	const view = new DataView(new ArrayBuffer(4));
	view.setUint16(order === "high-first" ? 0 : 2, first);
	view.setUint16(order === "high-first" ? 2 : 0, second);
	return view;
}

/** One register as a signed number, for example for a temperature below zero. */
export function toInt16(register: number): number {
	return (register << 16) >> 16;
}

/** The registers `index` and `index + 1` as an unsigned 32-bit number. */
export function toUint32(
	registers: number[],
	index = 0,
	order: WordOrder = "high-first",
): number {
	return pair(registers, index, order).getUint32(0);
}

/** The registers `index` and `index + 1` as a signed 32-bit number. */
export function toInt32(
	registers: number[],
	index = 0,
	order: WordOrder = "high-first",
): number {
	return pair(registers, index, order).getInt32(0);
}

/** The registers `index` and `index + 1` as a 32-bit floating-point number. */
export function toFloat32(
	registers: number[],
	index = 0,
	order: WordOrder = "high-first",
): number {
	return pair(registers, index, order).getFloat32(0);
}
