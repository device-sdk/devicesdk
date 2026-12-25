import { AsyncLocalStorage } from "node:async_hooks";
import type { DeviceResponse } from "../responses.js";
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

/**
 * Throws the canonical inter-device RPC depth error. Shared by the server
 * bridge, the harness registry and the CLI dev worker so the message and limit
 * cannot drift.
 * @internal Adapter seam; not part of the user script API.
 */
export function assertRpcCallDepth(depth: number): void {
	if (depth < MAX_CALL_DEPTH) return;
	throw new Error(
		`Inter-device RPC call depth limit (${MAX_CALL_DEPTH}) exceeded. ` +
			"This usually means devices are calling each other in a cycle.",
	);
}

/** JS identifier used for entrypoint/class names (mirrors server consts). */
export const JS_IDENTIFIER_REGEX = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * RPC call depth for the current async call. Threading it through ALS (rather
 * than a scoped env Proxy) keeps `this` bound to the real user instance, so
 * methods that use `#private` fields keep working.
 */
const rpcDepthStorage = new AsyncLocalStorage<number>();

export function currentRpcDepth(): number {
	return rpcDepthStorage.getStore() ?? 0;
}

/**
 * Runs `fn` at an explicit RPC depth. Event handlers (onMessage/onCron/...)
 * use depth 0 even when they are enqueued from inside an RPC method; otherwise
 * the dispatch chain would inherit the caller's depth.
 *
 * Limitation: async work the user schedules and that outlives the method (for
 * example `setTimeout(() => this.env.DEVICES.other...(), 0)`) keeps the depth
 * of the dispatch that created it. Awaiting/promise-chaining inside the method
 * propagates correctly; detached timers are documented, not rewritten.
 */
export function runWithRpcDepth<T>(depth: number, fn: () => T): T {
	return rpcDepthStorage.run(depth, fn);
}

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
	methods(): CallableMethod[];
}

/**
 * Proxy for `this.env.DEVICES`. The depth is read from ALS at call time, so a
 * method invocation does not need a synthetic `this`/env.
 */
export function makeDevicesProxy(bridge: EngineBridge): unknown {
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
								bridge(deviceSlug, methodName, args, currentRpcDepth());
						},
					},
				);
			},
		},
	);
}

/** The caller named something that is not RPC surface; the script is fine. */
function methodNotFound(message: string): Error {
	return Object.assign(new Error(message), { code: "method_not_found" });
}

/** Wraps a user-script instance in the stable worker surface. */
export function createWorker(
	instance: Record<string, unknown> & {
		crons?: Record<string, string>;
		env: unknown;
	},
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
		methods: () => callableMethods(Object.getPrototypeOf(target)),
		callMethod: async (name, args, callDepth) => {
			if (blocked.has(name)) {
				throw methodNotFound(`Cannot call "${name}" remotely`);
			}
			// Only methods defined on the user's own class are RPC surface.
			const userProto = Object.getPrototypeOf(target);
			if (!userProto || !Object.hasOwn(userProto, name)) {
				throw methodNotFound(`Method "${name}" not found`);
			}
			if (typeof target[name] !== "function") {
				throw methodNotFound(`Method "${name}" not found`);
			}
			return await rpcDepthStorage.run(callDepth ?? 0, () =>
				(target[name] as (...a: unknown[]) => Promise<unknown>)(...args),
			);
		},
	};
}

/** A method that callers can reach, with its parameters as written. */
export interface CallableMethod {
	name: string;
	params: string;
}

/** The parameter list in the source of a method: `level, time = 10`. */
function parameterList(fn: () => unknown): string {
	const source = Function.prototype.toString.call(fn);
	const start = source.indexOf("(");
	let depth = 0;
	for (let i = start; i >= 0 && i < source.length; i++) {
		if ("([{".includes(source[i] as string)) depth++;
		else if (")]}".includes(source[i] as string) && --depth === 0) {
			return source
				.slice(start + 1, i)
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, 200);
		}
	}
	return "";
}

/** What `callMethod` accepts, in the order of the class. */
export function callableMethods(prototype: object): CallableMethod[] {
	const blocked = new Set<string>(BLOCKED_METHODS);
	const methods: CallableMethod[] = [];
	for (const name of Object.getOwnPropertyNames(prototype)) {
		// The descriptor, so that a getter of the script does not run.
		const { value } = Object.getOwnPropertyDescriptor(prototype, name) ?? {};
		if (blocked.has(name) || typeof value !== "function") continue;
		methods.push({ name, params: parameterList(value) });
	}
	return methods;
}

export type ScriptLoader = (
	specifier: string,
) => Promise<Record<string, unknown>>;

export interface LoadEntrypointOptions {
	/**
	 * Module specifier (file URL / bare specifier) or an already-loaded
	 * namespace. Resolving and importing the specifier is the caller's
	 * responsibility; the engine only applies the loader when one is supplied.
	 */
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
	if (
		options.className !== undefined &&
		!JS_IDENTIFIER_REGEX.test(options.className)
	) {
		throw new Error(`Invalid entrypoint name "${options.className}"`);
	}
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
