import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { methodNameSchema } from "../../foundation/deviceActions";
import { resolveProject } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

const device = z.string().min(1).max(36).describe("Slug of the device.");
const entity = z
	.string()
	.min(1)
	.max(128)
	.describe(
		"What the script sends with DEVICE.emitState, or `temperature` and `gpio_pin_<n>` for the readings of the board.",
	);
const title = z.string().trim().max(100).optional();
const unit = z.string().trim().max(16).optional();

const panelCard = z.discriminatedUnion("type", [
	z
		.object({ type: z.literal("value"), title, device, entity, unit })
		.describe("The last value."),
	z
		.object({
			type: z.literal("chart"),
			title,
			unit,
			series: z.array(z.object({ device, entity })).min(1).max(6),
			hours: z.union([z.literal(1), z.literal(24), z.literal(168)]).default(24),
		})
		.describe("The history of numbers, also of different devices."),
	z
		.object({
			type: z.literal("button"),
			title,
			device,
			method: methodNameSchema,
			args: z.array(z.unknown()).max(16).default([]),
		})
		.describe("Calls a public method of the script."),
	z
		.object({
			type: z.literal("switch"),
			title,
			device,
			entity,
			method: methodNameSchema,
		})
		.describe(
			"Shows an on/off entity and calls the method with true or false.",
		),
	z
		.object({
			type: z.literal("slider"),
			title,
			unit,
			device,
			entity,
			method: methodNameSchema,
			min: z.number().default(0),
			max: z.number().default(100),
			step: z.number().positive().default(1),
		})
		.describe("Shows a number and calls the method with the new one."),
]);

/** Shared with the MCP tool. */
export const panelCards = z.array(panelCard).max(100);

const params = z.object({ projectId: z.string().min(1).max(36) });
const panelResponse = {
	description: "The cards, in the order of the screen",
	...contentJson(
		z.object({
			success: z.boolean(),
			result: z.object({ cards: panelCards }),
		}),
	),
};

export class GetProjectPanel extends BaseRoute {
	public schema = {
		tags: ["Projects"],
		summary: "Get the panel of a project",
		description:
			"The cards of the project's Panel page: values, charts and controls of its devices.",
		operationId: "projects-panel-get",
		request: { params },
		responses: {
			"200": panelResponse,
			"404": { description: "Project not found" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const project = await resolveProject(c, data.params.projectId);
		if (project instanceof Response) return project;
		const cards = project.panel ? JSON.parse(project.panel) : [];
		return c.json({ success: true, result: { cards } });
	}
}

export class SetProjectPanel extends BaseRoute {
	public schema = {
		tags: ["Projects"],
		summary: "Replace the panel of a project",
		operationId: "projects-panel-set",
		request: { params, body: contentJson(z.object({ cards: panelCards })) },
		responses: {
			"200": panelResponse,
			"400": { description: "A card is not valid" },
			"404": { description: "Project not found" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const project = await resolveProject(c, data.params.projectId);
		if (project instanceof Response) return project;
		const { cards } = data.body;
		c.env.qb.db
			.query("UPDATE projects SET panel = ?1, updated_at = ?2 WHERE id = ?3")
			.run(JSON.stringify(cards), Date.now(), project.id);
		return c.json({ success: true, result: { cards } });
	}
}
