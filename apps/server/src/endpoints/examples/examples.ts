import { DEVICE_TYPES } from "@devicesdk/core";
import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import {
	exampleBoards,
	exampleFor,
	exampleSummary,
	GALLERY,
} from "../../gallery/gallery";
import type { AppContext } from "../../types";
import { alertRuleFields } from "../devices/alertRules";
import { HaEntityDeclarationSchema } from "../devices/upsertDeviceEntities";
import { panelCards } from "../projects/projectPanel";

const summary = {
	id: z.string(),
	title: z.string(),
	category: z.string(),
	description: z.string(),
	boards: z.array(z.enum(DEVICE_TYPES)),
	docs_url: z.string(),
};

/** Shared with the MCP tools. */
export const exampleList = z.object({
	categories: z.array(z.object({ id: z.string(), title: z.string() })),
	examples: z.array(z.object(summary)),
});

export const exampleDetail = z.object({
	...summary,
	how: z.string(),
	board: z.enum(DEVICE_TYPES),
	parts: z.array(z.string()),
	pins: z
		.array(z.object({ name: z.string(), pin: z.number(), connect: z.string() }))
		.describe("`name` is the constant in the script."),
	wiring: z.array(z.string()).describe("The wires that do not go to a GPIO."),
	variables: z
		.array(
			z.object({
				key: z.string(),
				description: z.string(),
				example: z.string(),
			}),
		)
		.describe("Environment variables of the project that the script reads."),
	links: z
		.array(
			z.object({
				name: z.string(),
				description: z.string(),
				examples: z.array(z.string()),
				device: z.string(),
			}),
		)
		.describe(
			"Other devices of the project that the script calls. `name` is the constant in the script, `device` its value, and `examples` the automations that the other device can have.",
		),
	entities: z.array(HaEntityDeclarationSchema),
	alerts: z.array(z.object(alertRuleFields)),
	panel: panelCards,
	script: z.string(),
});

export const exampleQuery = {
	device_type: z
		.enum(DEVICE_TYPES)
		.default("pico-w")
		.describe("The script and the wiring use pins of this board."),
	device_id: z
		.string()
		.regex(/^[a-z][a-z0-9-]{0,35}$/)
		.default("my-device")
		.describe("Slug of the device, for the cards in `panel`."),
	links: z
		.string()
		.max(400)
		.regex(/^[A-Z_]+:[a-z][a-z0-9-]{0,35}(,[A-Z_]+:[a-z][a-z0-9-]{0,35})*$/)
		.optional()
		.describe(
			"Devices for the `links` of the automation, for example `LIGHT_DEVICE:hall,GARAGE_DEVICE:garage`.",
		),
	time_zone: z
		.string()
		.regex(/^[A-Za-z0-9_+/-]{1,64}$/)
		.refine((zone) => {
			try {
				return Boolean(new Intl.DateTimeFormat("en", { timeZone: zone }));
			} catch {
				return false;
			}
		}, "Unknown time zone")
		.optional()
		.describe(
			"For the schedules, for example `Europe/Lisbon`. UTC without it.",
		),
};

export class ListExamples extends BaseRoute {
	public schema = {
		tags: ["Examples"],
		summary: "List the gallery of ready-made automations",
		operationId: "examples-list",
		responses: {
			"200": {
				description: "The automations and their categories",
				...contentJson(z.object({ success: z.boolean(), result: exampleList })),
			},
		},
	};

	public async handle(c: AppContext) {
		return c.json({
			success: true,
			result: {
				categories: GALLERY.categories,
				examples: GALLERY.examples.map(exampleSummary),
			},
		});
	}
}

export class GetExample extends BaseRoute {
	public schema = {
		tags: ["Examples"],
		summary: "Get an automation of the gallery for one board",
		description:
			"Parts, wiring, script, variables, entities, alerts and panel cards. Nothing is installed: send them to the other endpoints.",
		operationId: "examples-get",
		request: {
			params: z.object({ exampleId: z.string().min(1).max(64) }),
			query: z.object(exampleQuery),
		},
		responses: {
			"200": {
				description: "The automation",
				...contentJson(
					z.object({ success: z.boolean(), result: exampleDetail }),
				),
			},
			"400": {
				description:
					"This board cannot run the automation, or a link is unknown",
			},
			"404": { description: "No automation with this id" },
		},
	};

	public async handle(c: AppContext) {
		const { params, query } = await this.getValidatedData<typeof this.schema>();
		const example = GALLERY.examples.find(({ id }) => id === params.exampleId);
		if (!example) {
			return c.json({ success: false, error: "Example not found" }, 404);
		}
		const boards = exampleBoards(example);
		if (!boards.includes(query.device_type)) {
			return c.json(
				{
					success: false,
					error: `"${example.title}" does not work on ${query.device_type}. Boards: ${boards.join(", ")}`,
				},
				400,
			);
		}
		const links = Object.fromEntries(
			(query.links?.split(",") ?? []).map((link) => link.split(":")),
		) as Record<string, string>;
		const names = (example.links ?? []).map(({ name }) => name);
		const unknown = Object.keys(links).find((name) => !names.includes(name));
		if (unknown) {
			return c.json(
				{
					success: false,
					error: `"${example.title}" has no link ${unknown}. Links: ${names.join(", ") || "none"}`,
				},
				400,
			);
		}
		return c.json({
			success: true,
			result: exampleFor(example, {
				board: query.device_type,
				device: query.device_id,
				timeZone: query.time_zone,
				links,
			}),
		});
	}
}
