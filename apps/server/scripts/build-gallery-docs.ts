#!/usr/bin/env bun
/**
 * Writes the pages of the gallery of automations from `examples/gallery`:
 * `bun run gallery-docs` in apps/server. `tests/unit/gallery.test.ts` fails
 * when the pages are out of date.
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import type { DeviceType } from "@devicesdk/core";
import {
	exampleBoards,
	examplePins,
	exampleSummary,
	GALLERY,
	type GalleryExample,
} from "../src/gallery/gallery";

export const GALLERY_DOCS_DIR = `${import.meta.dir}/../../docs/src/content/docs/automations`;

const BOARDS: Record<DeviceType, { name: string; page: string }> = {
	"pico-w": { name: "Pico W", page: "pico-w" },
	"pico2-w": { name: "Pico 2 W", page: "pico-2w" },
	esp32: { name: "ESP32", page: "esp32" },
	esp32c61: { name: "ESP32-C61", page: "esp32-c61" },
	esp32c3: { name: "ESP32-C3", page: "esp32-c3" },
	esp32s3: { name: "ESP32-S3", page: "esp32-s3" },
};

const list = (items: string[]) => items.map((item) => `- ${item}`).join("\n");

function duration(seconds: number): string {
	const [amount, unit] =
		seconds % 3600 === 0 ? [seconds / 3600, "hour"] : [seconds / 60, "minute"];
	return `${amount} ${unit}${amount === 1 ? "" : "s"}`;
}

/** A complete `devicesdk.ts` with the alerts of the automation. */
function configWithAlerts(example: GalleryExample): string {
	const className = /export class (\w+)/.exec(example.script)?.[1];
	const alerts = example.alerts.flatMap((alert) => [
		"        {",
		`          name: ${JSON.stringify(alert.name)},`,
		`          entity_id: ${JSON.stringify(alert.entity_id)},`,
		`          condition: ${JSON.stringify(alert.condition)},`,
		`          value: ${JSON.stringify(alert.value)},`,
		...(alert.for_seconds > 0
			? [
					`          for_seconds: ${alert.for_seconds}, // ${duration(alert.for_seconds)}`,
				]
			: []),
		"        },",
	]);
	return `import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "home",
  devices: {
    ${JSON.stringify(example.id)}: {
      main: "./src/devices/main.ts",
      className: ${JSON.stringify(className)},
      deviceType: ${JSON.stringify(exampleBoards(example)[0])},
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
${alerts.join("\n")}
      ],
    },
  },
});`;
}

function wiring(example: GalleryExample): string {
	const boards = exampleBoards(example);
	const pins = new Map(boards.map((b) => [b, examplePins(example, b)]));
	const table = [
		["Connect", ...boards.map((b) => BOARDS[b].name)],
		["---", ...boards.map(() => "---")],
		...example.pins.map(({ name, connect }) => [
			connect,
			...boards.map((b) => String(pins.get(b)?.get(name))),
		]),
	].map((cells) => `| ${cells.join(" | ")} |`);
	return [
		"The numbers are GPIO numbers. Turn the power off before you change a wire.",
		table.join("\n"),
		...(example.wiring.length > 0 ? [list(example.wiring)] : []),
	].join("\n\n");
}

function page(example: GalleryExample, order: number): string {
	const boards = exampleBoards(example);
	const sections: string[] = [
		`---
title: ${example.title}
description: ${JSON.stringify(`${example.description} Parts, wiring for each board and the script.`)}
sidebar:
  order: ${order}
---`,
		"<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->",
		example.description,
		example.how,
		`**Boards:** ${boards.map((b) => `[${BOARDS[b].name}](/hardware/${BOARDS[b].page}/)`).join(", ")}.`,
	];
	if (example.parts.length > 0) {
		sections.push("## Parts", list(["A supported board", ...example.parts]));
	}
	if (example.links?.length) {
		sections.push(
			"## Other boards",
			"Install these first, on other devices of the same project:",
			list(
				example.links.map(({ name, description, examples }) => {
					const names = examples.map((id) => {
						const other = GALLERY.examples.find((item) => item.id === id);
						return `[${other?.title}](/automations/${id}/)`;
					});
					return `${description}: ${new Intl.ListFormat("en", { type: "disjunction" }).format(names)}. \`${name}\` in the script is the name of that device.`;
				}),
			),
		);
	}
	if (example.pins.length > 0) sections.push("## Wiring", wiring(example));
	sections.push(
		"## Script",
		`In the dashboard, open **Gallery** and choose **${example.title}**. It puts in the pins of your board${example.links?.length ? ", the names of the other devices" : ""} and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:`,
		`\`\`\`typescript\n${example.script.trim()}\n\`\`\``,
	);
	if (example.variables.length > 0) {
		sections.push(
			"## Variables",
			"Set them on the **Environment Variables** page of the project:",
			list(
				example.variables.map(
					(v) =>
						`\`${v.key}\`: ${v.description}, for example \`${v.example}\`.`,
				),
			),
		);
	}
	if (example.alerts.length > 0) {
		sections.push(
			"## Alerts",
			"The gallery adds the alert to the **Alerts** page of the device. With the CLI, put it in `devicesdk.ts`, and `devicesdk deploy` sends it with the script:",
			`\`\`\`typescript\n${configWithAlerts(example)}\n\`\`\``,
			"To get the message on your phone, [set up alerts](/guides/alerts/) once on the server.",
		);
	}
	sections.push(
		"## Next steps",
		list([
			"[All automations](/automations/)",
			...(example.panel.length > 0
				? [
						"[Panel](/guides/panels/) - values and buttons on your phone",
						"[Home Assistant](/guides/home-assistant/) - use it in your other automations",
					]
				: [
						"[Device API](/concepts/device-api/) - everything that a script can do",
					]),
		]),
	);
	return `${sections.join("\n\n")}\n`;
}

function indexPage(): string {
	const categories = GALLERY.categories.map(({ id, title }) =>
		[
			`## ${title}`,
			list(
				GALLERY.examples
					.filter((example) => example.category === id)
					.map(
						(example) =>
							`**[${example.title}](/automations/${example.id}/)** ${example.description}`,
					),
			),
		].join("\n\n"),
	);
	return `---
title: Automations
description: Gallery of ready-made automations for the home and the garden - lights, thermostat, irrigation, garage door, alarms, energy - with parts, wiring for each board and a tested script.
sidebar:
  order: 0
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Ready-made automations: choose one, connect the parts and install it from the dashboard. Each has a list of parts, the wiring for your board and a script that you can change.

${categories.join("\n\n")}

## Install one from the dashboard

1. Open **Gallery** and choose an automation.
2. Click **Install**, and choose the project and the device. The device can be a new one.
3. Connect the parts as shown, and flash the board if it is new.

This deploys the script, with the pins of your board and your time zone. It also adds the alerts, the [Home Assistant](/guides/home-assistant/) entities and the cards of the [Panel](/guides/panels/). To change the automation later, open the **Script** page of the device.

Some automations need firmware 1.1.0: [update the board](/guides/updating-firmware/) first if it has an older one.

## With the CLI

Copy the script to a file of your [project](/quickstart/), for example \`src/devices/main.ts\`. Put the file, the name of the class and the [alerts](/guides/alerts/#alerts-in-code) of the page in \`devicesdk.ts\`, and run:

\`\`\`bash
devicesdk deploy
\`\`\`

All the scripts, each with a test, are in [examples/gallery](https://github.com/device-sdk/devicesdk/tree/main/examples/gallery).

## With an AI agent

With the [MCP server](/mcp/), ask for example: "install the thermostat of the gallery on my ESP32". The agent finds it with \`devicesdk_list_examples\` and \`devicesdk_get_example\`.

## Mains voltage

A relay that switches a lamp, a heater or a pump on 230 V or 120 V can kill you. Let an electrician do that part, or use a relay in a closed case that is made for it. Try everything first with a 12 V lamp.

## Related

- [Cookbook](/recipes/) - short recipes that show one feature each
- [Your first device](/first-device/) - start here if your board is new
`;
}

/** File name to content. */
export function galleryPages(): Map<string, string> {
	return new Map([
		["index.md", indexPage()],
		...GALLERY.examples.map(
			(example, index) =>
				[`${exampleSummary(example).id}.md`, page(example, index + 1)] as const,
		),
	]);
}

if (import.meta.main) {
	const pages = galleryPages();
	mkdirSync(GALLERY_DOCS_DIR, { recursive: true });
	for (const file of readdirSync(GALLERY_DOCS_DIR)) {
		if (!pages.has(file)) rmSync(`${GALLERY_DOCS_DIR}/${file}`);
	}
	for (const [file, content] of pages) {
		writeFileSync(`${GALLERY_DOCS_DIR}/${file}`, content);
	}
	console.log(`${pages.size} pages in apps/docs/src/content/docs/automations`);
}
