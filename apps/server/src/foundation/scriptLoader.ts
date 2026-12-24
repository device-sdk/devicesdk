import { realpathSync } from "node:fs";
import { plugin } from "bun";
import { installScriptModules } from "./scriptModules";
import { scanScript } from "./scriptValidator";

const installedFor = new Set<string>();

/**
 * Lets the device runtime import stored scripts written in TypeScript. They
 * are stored as uploaded, with a `.js` name, so that the dashboard shows the
 * source again and errors keep their line numbers.
 */
export function installScriptLoader(scriptsDir: string): void {
	installScriptModules();
	if (installedFor.has(scriptsDir)) return;
	installedFor.add(scriptsDir);
	// Bun resolves symbolic links before it asks a plugin.
	const directory = realpathSync(scriptsDir).replace(
		/[.*+?^${}()|[\]\\]/g,
		"\\$&",
	);
	plugin({
		name: "devicesdk-script-loader",
		setup(build) {
			build.onLoad(
				{ filter: new RegExp(`^${directory}/.*\\.js$`) },
				async ({ path }) => {
					const contents = await Bun.file(path).text();
					const scan = scanScript(contents);
					return { contents, loader: scan.ok ? scan.language : "js" };
				},
			);
		},
	});
}
