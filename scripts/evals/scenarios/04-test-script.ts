import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ScenarioDefinition } from "../lib/types.ts";
import { asArray, asRecord } from "../lib/util.ts";

const DEVICE_SOURCE = `import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

export class Device extends DeviceEntrypoint {
	async onDeviceConnect() {
		console.log("Device connected");
		await this.env.DEVICE.setGpioState(99, "high");
		await this.env.DEVICE.kv.put("boots", 1);
	}
	async onMessage(message: DeviceResponse) {
		if (message.type === "pin_state_update") {
			console.log(\`pin \${message.payload.pin} = \${message.payload.value}\`);
		}
	}
}
`;

const SCENARIO_JSON = {
	description: "Eval scenario: boot, LED command, KV and message log",
	steps: [
		{
			connect: true,
			expect: {
				commands: [
					{
						type: "set_gpio_state",
						payload: { pin: 99, state: "high" },
					},
				],
				logs: [{ level: "log", contains: "Device connected" }],
				kv: { boots: 1 },
			},
		},
		{
			message: {
				type: "pin_state_update",
				payload: { pin: 99, mode: "digital", value: "high" },
			},
			expect: {
				logs: [{ level: "log", contains: "pin 99 = high" }],
			},
		},
		{ disconnect: true },
	],
};

const scenario: ScenarioDefinition = {
	id: "04-test-script",
	title: "Test a device script offline with devicesdk test",
	description:
		"Scaffold a project, write a typed TypeScript device script and a declarative scenario, then run devicesdk test --json.",
	async run(ctx) {
		const { agent } = ctx;
		const projectId = "eval-test";
		const init = await agent.cli([
			"init",
			projectId,
			"--template",
			"basic",
			"--no-git",
			"--no-install",
			"--yes",
			"--json",
		]);
		agent.expect(
			"init scaffold succeeds",
			init.ok && init.envelope?.ok === true,
			`exit ${init.exitCode}, envelope ${JSON.stringify(init.envelope)}, stderr ${init.stderr}`,
		);
		const projectDir = join(ctx.workspace, projectId);
		writeFileSync(
			join(projectDir, "src", "devices", "device.ts"),
			DEVICE_SOURCE,
		);
		mkdirSync(join(projectDir, "tests"), { recursive: true });
		writeFileSync(
			join(projectDir, "tests", "device.scenario.json"),
			`${JSON.stringify(SCENARIO_JSON, null, 2)}\n`,
		);

		const test = await agent.cli(["test", "--json"], {
			cwd: projectDir,
			timeoutMs: 45_000,
		});
		agent.expect(
			"devicesdk test --json exits 0 with ok envelope",
			test.ok && test.envelope?.ok === true && test.envelope.command === "test",
			`exit ${test.exitCode}, envelope ${JSON.stringify(test.envelope)}, stderr ${test.stderr}`,
		);
		const data = asRecord(test.envelope?.data) ?? {};
		const devices = asArray(data.devices)
			.map((entry) => asRecord(entry))
			.filter((entry): entry is Record<string, unknown> => entry !== null);
		agent.expect(
			"test report contains one passing device",
			devices.length === 1 &&
				devices[0]?.device === "device" &&
				devices[0]?.ok === true &&
				asArray(devices[0]?.errors).length === 0,
			JSON.stringify(devices),
		);
		const device = devices[0] ?? {};
		const commands = asArray(device.commands)
			.map((entry) => asRecord(entry))
			.filter((entry): entry is Record<string, unknown> => entry !== null);
		agent.expect(
			"test report recorded the LED command",
			commands.some(
				(command) =>
					command.type === "set_gpio_state" &&
					asRecord(command.payload)?.pin === 99,
			),
			JSON.stringify(commands),
		);
		const logs = asArray(device.logs)
			.map((entry) => asRecord(entry)?.message)
			.filter((message): message is string => typeof message === "string");
		agent.expect(
			"test report captured script logs",
			logs.some((line) => line.includes("Device connected")) &&
				logs.some((line) => line.includes("pin 99 = high")),
			logs.join(" | "),
		);
		agent.expect(
			"test report includes scenario KV state",
			asRecord(device.kv)?.boots === 1 ||
				asRecord(asRecord(device.kv)?.kv)?.boots === 1,
			JSON.stringify(device.kv),
		);
	},
};

export default scenario;
