import { DoorAlert } from "@gallery/door-alert";
import doorAlert from "@gallery/door-alert.ts?raw";
import { GarageDoor } from "@gallery/garage-door";
import garageDoor from "@gallery/garage-door.ts?raw";
import { LightSwitch } from "@gallery/light-switch";
import lightSwitch from "@gallery/light-switch.ts?raw";
import { MotionLight } from "@gallery/motion-light";
import motionLight from "@gallery/motion-light.ts?raw";
import type { DeviceEntrypoint, UserWorkerEnv } from "@devicesdk/core";
import type { ScriptFile } from "./engine";

type Script = typeof DeviceEntrypoint<UserWorkerEnv>;

const file = (source: string, Class: Script): ScriptFile => ({
	source,
	create: (env) => new Class({} as never, env as never),
});

export const scripts = {
	"motion-light": file(motionLight, MotionLight),
	"light-switch": file(lightSwitch, LightSwitch),
	"door-alert": file(doorAlert, DoorAlert),
	"garage-door": file(garageDoor, GarageDoor),
};

export type ScriptId = keyof typeof scripts;
