// A Pico W or Pico 2 W that starts in its boot ROM, like after power on. What the
// emulators do not have is added here: writes to the flash (flash.mjs), a whole
// reset when the watchdog fires, a core that stops at a breakpoint, and time that jumps while the cores wait.

import { RP2040 } from "rp2040js";
import { RP2350 } from "rp2350js";
import { bootromB1 } from "rp2350js/bootroms";
import { connectQmi, connectSsi, FlashChip } from "./flash.mjs";

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

export class Board {
	/** `type`: "pico_w" or "pico2_w". `image`: the content of the flash from 0 on. */
	constructor(type, image) {
		this.type = type;
		this.flash = new Uint8Array(16 * 1024 * 1024).fill(0xff);
		this.flash.set(image);
		this.operations = [];
		this.output = "";
		this.resets = 0;
		this.seconds = 0;
		this.powerOn();
	}

	powerOn() {
		this.#start(new Uint32Array(8), 0);
	}

	/** Every register is new, only the scratch registers and the reason stay. */
	#start(scratch, reason) {
		const chip =
			this.type === "pico_w" ? new RP2040() : new RP2350({ coreArch: "arm" });
		chip.logger = quiet;
		if (this.type === "pico_w") {
			chip.loadBootrom(bootromB1);
			chip.qspi[1].padValue = 0x56; // input on, so that it reads the pull-up
			chip.qspi[1].setInputValue(true); // the BOOTSEL button is not pressed
			// VREG_AND_CHIP_RESET is missing: the boot ROM stops for a debugger there.
			chip.peripherals[0x40064].readUint32 = (offset) =>
				offset === 8 ? 0x100 : 0;
		}
		chip.flash.set(this.flash);
		this.flash = chip.flash;
		const spi = new FlashChip(chip.flash);
		spi.operations = this.operations;
		(this.type === "pico_w" ? connectSsi : connectQmi)(chip, spi);
		this.watchdog =
			chip.peripherals[this.type === "pico_w" ? 0x40058 : 0x400d8];
		// Two counts for each tick are an error of the RP2040 only.
		if (this.type === "pico2_w") this.watchdog.timer.frequency = 1e6;
		this.watchdog.scratchData.set(scratch);
		this.watchdog.reason = reason;
		this.watchdog.onWatchdogTrigger = () => {
			this.watchdog.timer.enable = false; // or it fires again at the same time
			this.resetPending = true;
		};
		chip.uart[0].onByte = (byte) => {
			this.output += String.fromCharCode(byte);
		};
		this.chip = chip;
		this.cores = this.type === "pico_w" ? [chip.core] : chip.core;
		// A breakpoint without a debugger stops the core until the next reset.
		this.halted = false;
		(this.type === "pico_w" ? chip : this.cores[0]).onBreak = () => {
			this.halted = true;
		};
		this.resetPending = false;
	}

	/** Runs until `done()` or for `seconds` of the time of the board. */
	run(seconds, done = () => false) {
		const end = this.seconds + seconds;
		while (this.seconds < end) {
			const { clock } = this.chip;
			const before = clock.nanos;
			for (let i = 0; i < 1000 && !this.resetPending; i++) {
				this.#step(clock);
				if (clock.nanos - before > 1e7) break;
			}
			this.seconds += (clock.nanos - before) / 1e9;
			if (this.resetPending) {
				this.resets++;
				this.#start(this.watchdog.scratchData, this.watchdog.reason);
			}
			if (done()) return true;
		}
		return done();
	}

	/** Runs until the UART had `text`; gives the output since the last call. */
	until(text, seconds = 12) {
		if (!this.run(seconds, () => this.output.includes(text))) {
			throw new Error(
				`no "${text}" after ${seconds} s at pc 0x${this.pc.toString(16)}, output: ${this.output}`,
			);
		}
		const at = this.output.indexOf(text) + text.length;
		const result = this.output.slice(0, at);
		this.output = this.output.slice(at);
		return result;
	}

	/** Runs until core 0 executes the instruction at `address`. */
	reaches(address, seconds) {
		if (address === undefined) throw new Error("no such function");
		const { clock } = this.chip;
		const end = clock.nanos + seconds * 1e9;
		while (clock.nanos < end && !this.resetPending) {
			if (this.pc === address) return true;
			this.#step(clock);
		}
		return false;
	}

	get pc() {
		return this.cores[0].PC >>> 0;
	}

	#step(clock) {
		if (this.halted) return clock.tick(clock.nanosToNextAlarm || 1e6);
		if (
			this.cores.every((core) => core.waiting) &&
			clock.nanosToNextAlarm > 0
		) {
			clock.tick(clock.nanosToNextAlarm);
		}
		if (this.type === "pico_w") {
			clock.tick(
				(this.chip.core.executeInstruction() * 1e9) / this.chip.clkSys,
			);
		} else {
			this.chip.step();
		}
	}
}
