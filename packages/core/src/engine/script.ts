import type { DeviceResponse } from "../responses.js";
import type { DeviceSenderInterface } from "../runtime.js";
import type { EngineBridge } from "./ports.js";

/**
 * Shared script-surface semantics: env shape, inter-device RPC depth, blocked
 * methods, lifecycle wrappers. Extracted from the server's `scriptHost.ts` so
 * the server, harness and CLI dev run identical rules.
 */

/** Mirrors the server's former rpcConstants.ts. */
export const BLOCKED_METHODS = [
	"onMessage",
	"onDeviceConnect",
	"onDeviceDisconnect",
	"onCron",
	"onAlarm",
	"getCrons",
	"constructor",
	"env",
	"ctx",
] as const;

export const MAX_CALL_DEPTH = 3;

export interface EngineEntrypoint {
	new (
		ctx: object,
		env: unknown,
	): Record<string, unknown> & {
		crons?: Record<string, string>;
		env: unknown;
	};
}

export type LifecycleHook =
	| "onDeviceConnect"
	| "onDeviceDisconnect"
	| "onMessage"
	| "onCron";

/** The wrapper surface the engine drives on a loaded script. */
export interface EngineWorker {
	onDeviceConnect(): Promise<void>;
	onDeviceDisconnect(): Promise<void>;
	onMessage(message: DeviceResponse): Promise<void>;
	getCrons(): Promise<Record<string, string>>;
	onCron(name: string): Promise<void>;
	callMethod(
		name: string,
		args: unknown[],
		callDepth?: number,
	): Promise<unknown>;
}

export interface EnvironmentOptions {
	sender: DeviceSenderInterface;
	bridge: EngineBridge;
	getVars: () => Promise<Record<string, string>> | Record<string, string>;
}

/** Builds the frozen `this.env` handed to the user script class. */
export async function createEnvironment(
	options: EnvironmentOptions,
): Promise<Record<string, unknown>> {
	const vars = {
		get: async (key: string) => (await options.getVars())[key],
		getAll: async () => ({ ...(await options.getVars()) }),
	};
	return Object.freeze({
		DEVICE: options.sender,
		DEVICES: makeDevicesProxy(options.bridge, 0),
		VARS: vars,
	});
}

/**
 * Proxy for `this.env.DEVICES`. `depth` is threaded by {@link createWorker} so
 * nested calls reach MAX_CALL_DEPTH. This is the fix for the server's current
 * scriptHost bug (it binds the method to the raw instance, so depth restarts
 * at 0 and cycles never bottom out).
 */
export function makeDevicesProxy(bridge: EngineBridge, depth: number): unknown {
	return new Proxy(
		{},
		{
			get(_target, deviceSlug) {
				if (typeof deviceSlug !== "string") return undefined;
				return new Proxy(
					{},
					{
						get(_inner, methodName) {
							if (typeof methodName !== "string") return undefined;
							if (methodName === "then") return undefined;
							return (...args: unknown[]) =>
								bridge(deviceSlug, methodName, args, depth);
						},
					},
				);
			},
		},
	);
}

export interface WorkerOptions {
	bridge: EngineBridge;
}

/** Wraps a user-script instance in the stable worker surface. */
export function createWorker(
	instance: Record<string, unknown> & {
		crons?: Record<string, string>;
		env: unknown;
	},
	options: WorkerOptions,
): EngineWorker {
	const target = instance;
	const blocked = new Set<string>(BLOCKED_METHODS);

	const invoke = async (hook: LifecycleHook, arg?: unknown) => {
		const fn = target[hook];
		if (typeof fn !== "function") return;
		await (fn as (...a: unknown[]) => unknown).call(target, arg);
	};

	return {
		onDeviceConnect: () => invoke("onDeviceConnect"),
		onDeviceDisconnect: () => invoke("onDeviceDisconnect"),
		onMessage: (message: DeviceResponse) => invoke("onMessage", message),
		getCrons: async () => (target.crons as Record<string, string>) ?? {},
		onCron: (name: string) => invoke("onCron", name),
		callMethod: async (name, args, callDepth) => {
			if (blocked.has(name)) {
				throw new Error(`Cannot call "${name}" remotely`);
			}
			// Only methods defined on the user's own class are RPC surface.
			const userProto = Object.getPrototypeOf(target);
			if (!userProto || !Object.hasOwn(userProto, name)) {
				throw new Error(`Method "${name}" not found`);
			}
			if (typeof target[name] !== "function") {
				throw new Error(`Method "${name}" not found`);
			}
			const depth = callDepth ?? 0;
			const scopedEnv = Object.freeze({
				...(target.env as object),
				DEVICES: makeDevicesProxy(options.bridge, depth),
			});
			// Bind to the proxy (not the raw instance): `this.env` inside the
			// method must resolve to the depth-scoped env.
			const scopedTarget: Record<string, unknown> = new Proxy(target, {
				get(t, prop) {
					if (prop === "env") return scopedEnv;
					const value = t[prop as keyof typeof t];
					return typeof value === "function" ? value.bind(scopedTarget) : value;
				},
			});
			return await (scopedTarget[name] as (...a: unknown[]) => unknown)(
				...args,
			);
		},
	};
}

export type ScriptLoader = (
	specifier: string,
) => Promise<Record<string, unknown>>;

export interface LoadEntrypointOptions {
	/** Module specifier (file URL / bare) or an already-loaded namespace. */
	bundle?: string | Record<string, unknown>;
	/** An already-imported class; takes precedence over `bundle`. */
	entrypoint?: EngineEntrypoint;
	className?: string;
	loader?: ScriptLoader;
}

/**
 * Loads a device-script class. The loader port keeps the engine runtime-neutral:
 * the server passes `import(pathToFileURL(...).href)`, the harness passes a
 * plain specifier or a namespace object.
 */
export async function loadEntrypoint(
	options: LoadEntrypointOptions,
): Promise<EngineEntrypoint> {
	if (options.entrypoint) return options.entrypoint;
	if (!options.bundle) {
		throw new Error(
			"An entrypoint class or a bundle specifier is required to load a device script.",
		);
	}

	let mod: Record<string, unknown>;
	if (typeof options.bundle === "string") {
		const loader =
			options.loader ??
			((specifier: string) =>
				import(specifier) as Promise<Record<string, unknown>>);
		try {
			mod = await loader(options.bundle);
		} catch (error) {
			throw new Error(
				`Failed to import the device bundle "${options.bundle}": ${
					error instanceof Error ? error.message : String(error)
				}`,
				{ cause: error },
			);
		}
	} else {
		mod = options.bundle;
	}

	const exported = Object.keys(mod).join(", ") || "none";
	let cls: unknown;
	if (options.className) {
		cls = mod[options.className] ?? mod.default;
	} else if (typeof mod.default === "function") {
		cls = mod.default;
	} else {
		const fns = Object.values(mod).filter((v) => typeof v === "function");
		cls = fns.length === 1 ? fns[0] : undefined;
	}

	if (typeof cls !== "function") {
		throw new Error(
			options.className
				? `Bundle does not export class "${options.className}" (exports found: ${exported}).`
				: `Bundle does not have a default export or a single named class (exports found: ${exported}). Pass className.`,
		);
	}
	return cls as EngineEntrypoint;
}
