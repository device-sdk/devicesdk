import * as core from "@devicesdk/core";
import * as esp32 from "@devicesdk/core/devices/esp32";
import * as pico from "@devicesdk/core/devices/pico";
import * as i2c from "@devicesdk/core/i2c";
import * as modbus from "@devicesdk/core/modbus";
import * as nextion from "@devicesdk/core/nextion";
import { plugin } from "bun";

const SCRIPT_MODULES: Record<string, object> = {
	"@devicesdk/core": core,
	"@devicesdk/core/devices/esp32": esp32,
	"@devicesdk/core/devices/pico": pico,
	"@devicesdk/core/i2c": i2c,
	"@devicesdk/core/modbus": modbus,
	"@devicesdk/core/nextion": nextion,
};

/** Packages a script can import without being bundled by the CLI. */
export const SCRIPT_MODULE_NAMES = Object.keys(SCRIPT_MODULES);

let installed = false;

/**
 * Makes those packages importable from scripts. They come from this process:
 * neither DATA_DIR nor the Docker image has a node_modules to resolve them.
 */
export function installScriptModules(): void {
	if (installed) return;
	installed = true;
	plugin({
		name: "devicesdk-script-modules",
		setup(build) {
			for (const [name, exports] of Object.entries(SCRIPT_MODULES)) {
				build.module(name, () => ({
					exports: { ...exports },
					loader: "object",
				}));
			}
		},
	});
}
