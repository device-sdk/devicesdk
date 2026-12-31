import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import type { DeviceType } from "@devicesdk/core";
import {
	GALLERY_DOCS_DIR,
	galleryPages,
} from "../../scripts/build-gallery-docs";
import { exampleDetail } from "../../src/endpoints/examples/examples";
import {
	pickEntrypoint,
	scanScript,
	validateUserScript,
} from "../../src/foundation/scriptValidator";
import { BOARD_PINS } from "../../src/gallery/boardPins";
import {
	exampleBoards,
	exampleFor,
	examplePins,
	GALLERY,
} from "../../src/gallery/gallery";

/** Read by the chip at the start, or used by flash, USB or serial port. */
const RESERVED: Record<DeviceType, number[]> = {
	"pico-w": [23, 24, 25, 29],
	"pico2-w": [23, 24, 25, 29],
	esp32: [0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 15],
	esp32c3: [2, 8, 9, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21],
	esp32c61: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 19, 20, 21],
	esp32s3: [0, 3, 19, 20, 26, 27, 28, 29, 30, 31, 32, 43, 44, 45, 46],
};

const cases = GALLERY.examples.flatMap((example) =>
	exampleBoards(example).map((board) => ({
		name: `${example.id} on ${board}`,
		example,
		board,
	})),
);

describe("gallery", () => {
	test("ids are unique and every category has examples", () => {
		const ids = GALLERY.examples.map(({ id }) => id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(new Set(GALLERY.examples.map(({ category }) => category))).toEqual(
			new Set(GALLERY.categories.map(({ id }) => id)),
		);
	});

	test.each(cases)("$name", async ({ example, board }) => {
		const result = exampleFor(example, {
			board,
			device: "lamp",
			timeZone: "Europe/Lisbon",
			links: Object.fromEntries(
				(example.links ?? []).map(({ name }) => [name, `my-${name.length}`]),
			),
		});
		expect(exampleDetail.safeParse(result).error).toBeUndefined();

		const pins = result.pins.map(({ pin }) => pin);
		expect(new Set(pins).size).toBe(pins.length);
		expect(pins.filter((pin) => RESERVED[board].includes(pin))).toEqual([]);

		// Every pin of the script is described, and gets the one of the board.
		const constants = [
			...result.script.matchAll(/^const (\w+_PIN) = (\d+);/gm),
		].filter(([, , pin]) => pin !== "99");
		expect(
			Object.fromEntries(constants.map((m) => [m[1], Number(m[2])])),
		).toEqual(Object.fromEntries(examplePins(example, board)));
		expect(result.script).not.toContain('TIME_ZONE = "UTC"');

		// The links are in the script, and call methods that the others have.
		expect(
			[...result.script.matchAll(/^const (\w+_DEVICE) = "(.+)";/gm)].map(
				([, name, device]) => ({ name, device }),
			),
		).toEqual(result.links.map(({ name, device }) => ({ name, device })));
		for (const link of result.links) {
			const [, method] =
				new RegExp(`\\[${link.name}\\]: \\{\\s*(\\w+)\\(`).exec(
					result.script,
				) ?? [];
			for (const id of link.examples) {
				const other = GALLERY.examples.find((item) => item.id === id);
				expect(other?.script).toContain(`  async ${method}(`);
			}
		}

		const scan = scanScript(result.script);
		const entrypoint = scan.ok ? pickEntrypoint(scan.exports) : null;
		expect(entrypoint).toBeString();
		const { errors } = await validateUserScript(
			result.script,
			entrypoint as string,
		);
		expect(errors).toEqual([]);

		// Names in the metadata exist in the script.
		for (const { entity_id } of [...result.entities, ...result.alerts]) {
			expect(result.script).toContain(`"${entity_id}"`);
		}
		for (const card of result.panel) {
			if ("method" in card) expect(card.method).toBeString();
			if (typeof card.method === "string") {
				expect(result.script).toContain(`async ${card.method}(`);
			}
		}
		for (const { key } of result.variables) {
			expect(result.script).toContain(`VARS.get("${key}")`);
		}
	});

	test("the scripts in the repository have the pins of a Pico W", () => {
		for (const example of GALLERY.examples) {
			if (!exampleBoards(example).includes("pico-w")) continue;
			const { script } = exampleFor(example, { board: "pico-w", device: "a" });
			expect(script).toBe(example.script);
		}
	});

	test("each board has pins of every kind", () => {
		for (const pins of Object.values(BOARD_PINS)) {
			for (const list of Object.values(pins)) {
				expect(list.length).toBeGreaterThan(0);
			}
		}
	});

	test("the docs are up to date: run `bun run gallery-docs`", () => {
		const files = readdirSync(GALLERY_DOCS_DIR);
		const written = new Map(
			files.map((file) => [
				file,
				readFileSync(`${GALLERY_DOCS_DIR}/${file}`, "utf8"),
			]),
		);
		expect(Object.fromEntries(written)).toEqual(
			Object.fromEntries(galleryPages()),
		);
	});
});
