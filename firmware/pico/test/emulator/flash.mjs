// The flash chip and the two controllers that talk to it. The emulators map the
// flash for reads only: a program or an erase does nothing there. This adds the
// serial commands that the boot ROMs use, so the real code writes the flash.

const PAGE = 256;

/** NOR flash behind SPI, one byte at a time. `bytes` is the mapped memory. */
export class FlashChip {
	constructor(bytes) {
		this.bytes = bytes;
		this.writeEnabled = false;
		this.operations = [];
		this.command = [];
	}

	deselect() {
		const [code, a2, a1, a0, ...data] = this.command;
		this.command = [];
		if (code === 0x06) this.writeEnabled = true;
		if (code === 0x04) this.writeEnabled = false;
		if (!this.writeEnabled || a0 === undefined) return;
		const address = (a2 << 16) | (a1 << 8) | a0;
		const erase = { 32: 0x1000, 82: 0x8000, 216: 0x10000 }[code];
		if (erase) {
			const start = address - (address % erase);
			this.bytes.fill(0xff, start, start + erase);
			this.operations.push({ type: "erase", address: start, size: erase });
		} else if (code === 0x02) {
			const page = address - (address % PAGE);
			data.forEach((byte, i) => {
				// A program only clears bits, and it stays in its page.
				this.bytes[page + ((address + i) % PAGE)] &= byte;
			});
			this.operations.push({ type: "program", address, size: data.length });
		} else return;
		this.writeEnabled = false;
	}

	exchange(byte) {
		const at = this.command.push(byte) - 1;
		const [code, a2, a1, a0] = this.command;
		if (at === 0) return 0xff;
		if (code === 0x05) return this.writeEnabled ? 2 : 0; // never busy
		if (code === 0x35) return 2; // quad mode is on
		if (code === 0x9f) return [0, 0xef, 0x40, 0x15][at] ?? 0;
		const dummies = { 3: 4, 11: 5 }[code];
		if (dummies && at >= dummies) {
			const address = (a2 << 16) | (a1 << 8) | a0;
			return this.bytes[address + at - dummies];
		}
		return 0xff;
	}
}

/** RP2040: the SSI, with the chip select that IO_QSPI can force. */
export function connectSsi(chip, flash) {
	const received = [];
	let forced = 0; // OUTOVER of the select pin: 2 low, 3 high
	const registers = new Map();
	const ssi = chip.peripherals[0x18000];
	const ioQspi = chip.peripherals[0x40018];
	const read = ssi.readUint32.bind(ssi);
	const write = ssi.writeUint32.bind(ssi);
	ssi.readUint32 = (offset) => {
		if (offset === 0x20) return 0; // TXFLR
		if (offset === 0x24) return received.length; // RXFLR
		if (offset === 0x28) {
			// The controller is idle, so it releases a select pin of its own.
			if (forced === 0) flash.deselect();
			return 0x6 | (received.length ? 0x8 : 0);
		}
		if (offset === 0x60) return received.shift() ?? 0;
		return read(offset);
	};
	ssi.writeUint32 = (offset, value) => {
		if (offset === 0x08) received.length = 0; // SSIENR clears the FIFOs
		if (offset !== 0x60) return write(offset, value);
		received.push(forced === 3 ? 0xff : flash.exchange(value & 0xff));
	};
	ioQspi.readUint32 = (offset) => registers.get(offset) ?? 0;
	ioQspi.writeUint32 = (offset, value) => {
		registers.set(offset, value);
		if (offset !== 0x0c) return;
		const before = forced;
		forced = (value >>> 8) & 3;
		if (before === 2 && forced !== 2) flash.deselect();
	};
}

/** RP2350: the direct mode of the QMI. */
export function connectQmi(chip, flash) {
	const received = [];
	const waiting = []; // written before the direct mode is on
	let csr = 0;
	const qmi = chip.peripherals[0x400d0];
	// The boot ROM stops an erase when IO_QSPI does not read 0.
	const pins = new Map();
	chip.peripherals[0x40030].readUint32 = (offset) => pins.get(offset) ?? 0;
	chip.peripherals[0x40030].writeUint32 = (offset, value) =>
		pins.set(offset, value);
	const read = qmi.readUint32.bind(qmi);
	const write = qmi.writeUint32.bind(qmi);
	const enabled = () => (csr & 0x1) !== 0;
	const selected = () => (csr & 0x4) !== 0; // ASSERT_CS0N
	const automatic = () => (csr & 0x40) !== 0; // AUTO_CS0N

	const send = (value) => {
		const bytes =
			value & 0x40000 ? [value & 0xff, (value >>> 8) & 0xff] : [value & 0xff];
		let word = 0;
		bytes.forEach((byte, i) => {
			const answer = selected() || automatic() ? flash.exchange(byte) : 0xff;
			word |= answer << (8 * i);
		});
		if (!(value & 0x100000)) received.push(word); // NOPUSH
	};

	qmi.readUint32 = (offset) => {
		if (offset === 0x00) {
			if (automatic() && !selected()) flash.deselect();
			// TXEMPTY, and RXEMPTY or the level
			return (
				csr |
				0x800 |
				(received.length ? Math.min(received.length, 4) << 18 : 0x10000)
			);
		}
		if (offset === 0x08) return received.shift() ?? 0;
		return read(offset);
	};
	qmi.writeUint32 = (offset, value) => {
		if (offset === 0x00) {
			const before = selected();
			csr = value & 0x3fc000fd;
			if (before && !selected()) flash.deselect();
			if (enabled()) for (const word of waiting.splice(0)) send(word);
		} else if (offset === 0x04) {
			if (enabled()) send(value);
			else waiting.push(value);
		} else {
			write(offset, value);
		}
	};
}
