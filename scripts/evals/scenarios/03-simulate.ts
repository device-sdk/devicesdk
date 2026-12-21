import { createProjectAndDevice } from "../lib/flows.ts";
import { describeToolResult } from "../lib/mcp.ts";
import type { ScenarioDefinition } from "../lib/types.ts";
import { asArray, asRecord } from "../lib/util.ts";

const SIM_SCRIPT = `export class Sim {
	constructor(_ctx, env) { this.env = env; }
	async onDeviceConnect() {
		console.log("connected");
		await this.env.DEVICE.setGpioState(99, "high");
		await this.env.DEVICE.kv.put("boots", 1);
	}
	async onMessage(message) {
		if (message.type === "temperature_result") {
			console.log("temp " + message.payload.celsius);
			await this.env.DEVICE.kv.put("temp", message.payload.celsius);
			await this.env.DEVICE.emitState("temperature", message.payload.celsius);
		}
	}
	async ping(value) { return value * 2; }
}
`;

const scenario: ScenarioDefinition = {
	id: "03-simulate",
	title: "Simulate a device script through MCP",
	description:
		"Create a project/device via MCP and run an inline bundle through devicesdk_simulate with connect, message and call steps.",
	async run(ctx) {
		const { agent } = ctx;
		const projectId = "eval-sim";
		const deviceId = "sensor";
		await createProjectAndDevice(agent, projectId, deviceId);

		const simulate = await agent.mcpCall("devicesdk_simulate", {
			projectId,
			deviceId,
			script: SIM_SCRIPT,
			entrypoint: "Sim",
			steps: [
				{ connect: true },
				{
					message: {
						type: "temperature_result",
						payload: { celsius: 21.5 },
					},
				},
				{ call: { method: "ping", args: [21] } },
			],
		});
		agent.expect(
			"devicesdk_simulate succeeds",
			simulate.ok,
			describeToolResult(simulate),
		);
		const result = asRecord(simulate.result) ?? {};
		agent.expect(
			"simulation reports inline script source and no errors",
			result.script_source === "inline" &&
				result.ok === true &&
				asArray(result.errors).length === 0,
			JSON.stringify({
				source: result.script_source,
				ok: result.ok,
				errors: result.errors,
			}),
		);
		const logs = asArray(result.logs)
			.map((entry) => asRecord(entry)?.message)
			.filter((message): message is string => typeof message === "string");
		agent.expect(
			"simulation captured connect and message logs",
			logs.some((line) => line.includes("connected")) &&
				logs.some((line) => line.includes("temp 21.5")),
			logs.join(" | "),
		);
		const commands = asArray(result.commands)
			.map((entry) => asRecord(entry))
			.filter((entry): entry is Record<string, unknown> => entry !== null);
		agent.expect(
			"simulation recorded the LED GPIO command",
			commands.some((command) => {
				const payload = asRecord(command.payload);
				return (
					command.type === "set_gpio_state" &&
					payload?.pin === 99 &&
					payload?.state === "high"
				);
			}),
			JSON.stringify(commands),
		);
		const kv = asRecord(result.kv) ?? {};
		agent.expect(
			"simulation recorded KV writes",
			kv.boots === 1 && kv.temp === 21.5,
			JSON.stringify(kv),
		);
		const state = asArray(result.state)
			.map((entry) => asRecord(entry))
			.filter((entry): entry is Record<string, unknown> => entry !== null);
		agent.expect(
			"simulation recorded emitted state",
			state.some(
				(entry) => entry.entityId === "temperature" && entry.value === 21.5,
			),
			JSON.stringify(state),
		);
	},
};

export default scenario;
