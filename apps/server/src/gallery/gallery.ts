import {
	type AlertDeclaration,
	DEVICE_TYPES,
	type DeviceType,
	type HaEntityDeclaration,
} from "@devicesdk/core";
import { BOARD_PINS, type PinKind } from "./boardPins";
import { readGallery } from "./readGallery" with { type: "macro" };

const DOCS = "https://docs.devicesdk.com/automations";

/** What `examples/gallery/gallery.json` has for each script. */
export interface GalleryExample {
	id: string;
	title: string;
	category: string;
	description: string;
	how: string;
	/** Without it, every board. */
	boards?: DeviceType[];
	parts: string[];
	/** `name` is the constant in the script. */
	pins: { name: string; kind: PinKind; connect: string }[];
	wiring: string[];
	variables: { key: string; description: string; example: string }[];
	/**
	 * Other devices of the project that the script calls. `name` is the constant
	 * with the slug; `examples` are the automations that the device can have.
	 */
	links?: { name: string; description: string; examples: string[] }[];
	/** `pin` is the name of a constant. */
	entities: (Omit<HaEntityDeclaration, "pin"> & { pin?: string })[];
	alerts: (AlertDeclaration & { name: string; for_seconds: number })[];
	panel: ({ type: string; entities?: string[] } & Record<string, unknown>)[];
	script: string;
}

export interface Gallery {
	categories: { id: string; title: string }[];
	examples: GalleryExample[];
}

export const GALLERY: Gallery = readGallery();

export const exampleBoards = (example: GalleryExample): DeviceType[] =>
	example.boards ?? [...DEVICE_TYPES];

export const exampleSummary = (example: GalleryExample) => ({
	id: example.id,
	title: example.title,
	category: example.category,
	description: example.description,
	boards: exampleBoards(example),
	docs_url: `${DOCS}/${example.id}/`,
});

/** The pin of each constant of the script on this board. */
export function examplePins(
	example: GalleryExample,
	board: DeviceType,
): Map<string, number> {
	const used = new Map<PinKind, number>();
	return new Map(
		example.pins.map(({ name, kind }) => {
			const index = used.get(kind) ?? 0;
			used.set(kind, index + 1);
			const pin = BOARD_PINS[board][kind][index];
			if (pin === undefined) throw new Error(`No ${kind} pin left on ${board}`);
			return [name, pin];
		}),
	);
}

/** An example with the pins of the board, ready to use on one device. */
export function exampleFor(
	example: GalleryExample,
	options: {
		board: DeviceType;
		device: string;
		timeZone?: string;
		/** Constant of the link to the slug of the device. */
		links?: Record<string, string>;
	},
) {
	const pins = examplePins(example, options.board);
	let script = example.script;
	for (const [name, pin] of pins) {
		script = script.replace(
			new RegExp(`^const ${name} = \\d+;`, "m"),
			`const ${name} = ${pin};`,
		);
	}
	const links = (example.links ?? []).map((link) => ({
		...link,
		device: options.links?.[link.name] ?? (link.examples[0] as string),
	}));
	for (const { name, device } of links) {
		script = script.replace(
			new RegExp(`^const ${name} = "[^"]*";`, "m"),
			`const ${name} = "${device}";`,
		);
	}
	if (options.timeZone) {
		script = script.replace(
			/^const TIME_ZONE = .*$/m,
			`const TIME_ZONE = "${options.timeZone}";`,
		);
	}
	return {
		...exampleSummary(example),
		how: example.how,
		board: options.board,
		parts: example.parts,
		pins: example.pins.map(({ name, connect }) => ({
			name,
			pin: pins.get(name) as number,
			connect,
		})),
		wiring: example.wiring,
		variables: example.variables,
		links,
		entities: example.entities.map(({ pin, ...entity }) =>
			pin === undefined ? entity : { ...entity, pin: pins.get(pin) },
		),
		alerts: example.alerts,
		panel: example.panel.map(({ entities, ...card }) =>
			entities
				? {
						...card,
						series: entities.map((entity) => ({
							device: options.device,
							entity,
						})),
					}
				: { ...card, device: options.device },
		),
		script,
	};
}
