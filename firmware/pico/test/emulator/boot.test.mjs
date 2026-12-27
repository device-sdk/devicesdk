// The real bootloader, started by the real boot ROM of each chip, with small
// applications in both slots. Build first, in firmware/pico:
//
//   bash scripts/build-boards.sh -DDEVICESDK_BOOT_TESTS=ON
//
// PICO_W_BUILD and PICO2_W_BUILD select other build directories. With only one
// of them only that chip is tested.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { Board } from "./board.mjs";
import { symbols } from "./elf.mjs";

const { PICO_W_BUILD, PICO2_W_BUILD } = process.env;
const builds =
	PICO_W_BUILD || PICO2_W_BUILD
		? { pico_w: PICO_W_BUILD, pico2_w: PICO2_W_BUILD }
		: { pico_w: "../../build/pico_w", pico2_w: "../../build/pico2_w" };

const KB = 1024;
const SLOT_A = 0xa000;
const BOARDS = [
	{
		type: "pico_w",
		build: builds.pico_w,
		slotB: SLOT_A + 964 * KB,
		vectors: 0x100,
		clock: 125,
	},
	{
		type: "pico2_w",
		build: builds.pico2_w,
		slotB: SLOT_A + 1988 * KB,
		vectors: 0,
		clock: 150,
	},
].filter((board) => board.build);

test("there is a build to test", () => assert.ok(BOARDS.length > 0));

for (const { type, build, slotB, vectors, clock } of BOARDS) {
	const file = (name) => readFileSync(path.join(build, name));

	/** Flash like after a USB flash, with `planB` also an image in slot B. */
	function board(planA, planB) {
		const image = new Uint8Array(slotB + 200 * KB).fill(0xff);
		const usb = file("boot-test.bin");
		image.set(usb);
		if (planB !== undefined) image.set(file("boot-test-b.bin"), slotB);
		for (const [plan, start, end] of [
			[planA, 0, slotB],
			[planB, slotB, image.length],
		]) {
			if (!plan) continue;
			const marker = Buffer.from("BOOT-TEST-PLAN:");
			const at = Buffer.from(image.buffer, start, end - start).indexOf(marker);
			assert.notEqual(at, -1);
			image.set(Buffer.from(plan), start + at + marker.length);
		}
		return new Board(type, image);
	}

	const damage = (pico, slot) =>
		pico.flash.fill(0xff, slot + vectors, slot + vectors + 256);

	const START_A = "slot A trial 0 watchdog 0";
	const START_B = "slot B trial 0 watchdog 0";
	const TRIAL_B = "slot B trial 1 watchdog 1";

	describe(type, () => {
		test("an empty boot state starts slot A, and nothing is written", () => {
			const pico = board("S");
			const output = pico.until("stays");
			assert.match(output, /^slot A trial 0 watchdog 0 caused 0\r?\n/);
			// Clocks, timer and interrupts work after the jump.
			assert.match(output, new RegExp(`clock ${clock} slept 1`));
			pico.run(20);
			assert.equal(pico.resets, 0);
			assert.deepEqual(pico.operations, []);
		});

		test("an update is tried and stays when it is confirmed", () => {
			const pico = board("U", "CSS");
			pico.until("prepare 1");
			pico.until("update 1");
			const trial = pico.until("stays");
			assert.match(trial, new RegExp(`${TRIAL_B} caused 1`));
			assert.match(trial, new RegExp(`clock ${clock} slept 1`));
			assert.match(trial, /confirm 1/);
			for (let i = 0; i < 2; i++) {
				pico.powerOn();
				pico.output = "";
				assert.match(pico.until("caused"), new RegExp(START_B));
			}
		});

		for (const [plan, name] of [
			["F", "crashes"],
			["H", "hangs"],
			["R", "restarts without a confirmation"],
		]) {
			test(`an update that ${name} goes back to slot A`, () => {
				const pico = board("US", plan);
				pico.until("update 1");
				pico.until(TRIAL_B);
				const start = pico.seconds;
				assert.match(pico.until("stays"), new RegExp(`${START_A} caused 1`));
				if (plan !== "R") {
					const waited = pico.seconds - start;
					assert.ok(waited > 7 && waited < 10, `${waited} s`);
				}
				pico.powerOn();
				assert.match(pico.until("caused"), new RegExp(START_A));
				assert.doesNotMatch(pico.output, /slot B/);
			});
		}

		test("the bootloader starts the watchdog before the application", () => {
			// This image never gets to its first line.
			const pico = board("US", "S");
			pico.until("update 1");
			const reset = slotB + vectors + 4;
			const entry = new DataView(pico.flash.buffer).getUint32(reset, true);
			// "bkpt" at the reset handler
			pico.flash.set([0x00, 0xbe], (entry & ~1) - 0x10000000);
			assert.match(pico.until("caused", 20), new RegExp(START_A));
			assert.doesNotMatch(pico.output, /slot B/);
		});

		test("a damaged update never starts", () => {
			const pico = board("US", "S");
			pico.until("update 1");
			damage(pico, slotB);
			assert.match(pico.until("caused"), new RegExp(START_A));
		});

		test("a confirmed slot that is damaged later is not used", () => {
			const pico = board("US", "C");
			pico.until("confirm 1");
			damage(pico, slotB);
			pico.powerOn();
			pico.output = "";
			assert.match(pico.until("caused"), new RegExp(START_A));
		});

		test("updates go from one slot to the other and back", () => {
			const pico = board("UC", "US");
			pico.until("update 1");
			// Slot B is on trial, so it must not start an update.
			assert.match(pico.until("update 1"), /prepare 0/);
			assert.match(pico.until("confirm 1"), /slot A trial 1 watchdog 1/);
			pico.powerOn();
			assert.match(pico.until("caused"), new RegExp(START_A));
		});

		test("without a good slot the board is a USB drive", () => {
			const pico = board("S", "S");
			damage(pico, SLOT_A);
			damage(pico, slotB);
			if (type === "pico2_w") {
				// The boot ROM restarts and reads in the scratch registers what to do.
				// rp2350js cannot run its USB part, which is code for the non-secure state.
				pico.run(1, () => pico.resets === 1);
				const scratch = [...pico.watchdog.scratchData.slice(4)];
				const magic = 0xb007c0d3;
				const bootsel = 2;
				assert.deepEqual(scratch, [magic, -bootsel >>> 0, bootsel, magic]);
			} else {
				pico.run(0.2);
				assert.ok(pico.pc < 0x4000, "the boot ROM waits for USB");
			}
			assert.equal(pico.output, "");
		});

		if (type === "pico2_w") {
			// rp2040js has only one core.
			test("the second core starts", () => {
				assert.match(board("1").until("stays"), /core1 42/);
			});
		}

		for (const slot of ["a", "b"]) {
			test(`the real application starts in slot ${slot.toUpperCase()}`, () => {
				const name = `devicesdk-client-${slot}`;
				const image = new Uint8Array(4096 * KB).fill(0xff);
				image.set(file("devicesdk-client.bin"));
				if (slot === "b") {
					image.set(file(`${name}.bin`), slotB);
					image.fill(0xff, SLOT_A, SLOT_A + 4096);
				}
				const pico = new Board(type, image);
				const address = symbols(file(`${name}.elf`));
				// The driver of the Wi-Fi chip waits for an answer that never comes.
				for (const step of ["main", "stdio_usb_init", "cyw43_ll_bus_init"]) {
					assert.ok(pico.reaches(address.get(step), 5), `${step} runs`);
				}
			});
		}
	});
}
