import { MAX_SCRIPT_SIZE_BYTES } from "@devicesdk/core";
import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import {
	pickEntrypoint,
	scanScript,
	validateUserScript,
} from "../../foundation/scriptValidator";
import type { AppContext } from "../../types";

export const scriptDiagnosticSchema = z.object({
	message: z.string(),
	line: z.number().optional().describe("1-based; absent without a position"),
	column: z.number().optional(),
});

export class CheckScript extends BaseRoute {
	public schema = {
		tags: ["Scripts"],
		summary: "Check a script without deploying it",
		description:
			"Runs the checks of an upload: syntax, imports and the exported class. " +
			"The script is not executed or stored.",
		operationId: "scripts-check",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
			}),
			body: contentJson(
				z.object({ script: z.string().max(MAX_SCRIPT_SIZE_BYTES) }),
			),
		},
		responses: {
			"200": {
				description: "The problems found; none means that it can be deployed",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({ errors: z.array(scriptDiagnosticSchema) }),
					}),
				),
			},
		},
	};

	public async handle(c: AppContext) {
		const { body } = await this.getValidatedData<typeof this.schema>();
		return c.json({
			success: true,
			result: { errors: await checkScript(body.script) },
		});
	}
}

async function checkScript(script: string) {
	const scan = scanScript(script);
	const entrypoint = scan.ok ? pickEntrypoint(scan.exports) : null;
	// Several classes are fine here: the upload prefers the deployed one.
	const name = entrypoint ?? (scan.ok ? scan.exports[0] : undefined);
	return (await validateUserScript(script, name ?? "default")).diagnostics;
}
