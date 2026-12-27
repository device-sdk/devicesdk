import {
	ALERT_CONDITIONS,
	type AlertDeclaration,
	DEVICE_TYPES,
	type DeviceType,
	findAlertProblem,
	type HaEntityDeclaration,
	MAX_ALERTS_PER_DEVICE,
	TRANSPORT_NAMES,
} from "@devicesdk/core";
import { z } from "zod";

// Re-export the canonical types from core so CLI consumers (e.g. downstream
// configs) can continue to `import { DeviceType, HaEntityDeclaration } from "@devicesdk/cli"`.
export type {
	AlertDeclaration,
	DeviceType,
	HaEntityDeclaration,
} from "@devicesdk/core";

// Slug shape shared by project IDs and device IDs: a lowercase letter, then
// lowercase letters, digits, and hyphens, max 32 chars. Mirrors the server's
// RESOURCE_LIMITS slug validation - the CLI rejects early so a bad config
// never survives to deploy.
export const ID_SLUG_REGEX = /^[a-z][a-z0-9-]{0,31}$/;

const deviceTypeSchema: z.ZodType<DeviceType> = z.enum(DEVICE_TYPES);

// Zod schema must stay in the CLI (core has no runtime deps). The type assertion
// below ensures this schema shape matches `HaEntityDeclaration` from core - if
// the two drift, `z.ZodType<HaEntityDeclaration>` will fail to typecheck.
const HaEntityDeclarationSchema: z.ZodType<HaEntityDeclaration> = z
	.object({
		entity_id: z
			.string()
			.min(1)
			.max(64)
			.regex(
				/^[a-z][a-z0-9_]*$/,
				"entity_id must be lowercase letters, digits, and underscores, starting with a letter",
			),
		type: z.enum(["binary_sensor", "sensor", "switch", "light", "number"]),
		name: z.string().min(1).max(128),
		device_class: z.string().max(64).optional(),
		unit: z.string().max(32).optional(),
		source: z.enum([
			"gpio_state_changed",
			"pin_state_update",
			"temperature_result",
			"user",
		]),
		pin: z.number().int().min(0).max(255).optional(),
		state_map: z
			.object({
				high: z.string().max(32),
				low: z.string().max(32),
			})
			.optional(),
		method: z
			.string()
			.max(64)
			.regex(/^[A-Za-z_$][A-Za-z0-9_$]*$/, "must be a method name")
			.optional(),
		min: z.number().optional(),
		max: z.number().optional(),
		step: z.number().positive().optional(),
		light_type: z.enum(["pwm", "ws2812"]).optional(),
		pwm_frequency: z.number().int().positive().optional(),
		num_leds: z.number().int().positive().max(1024).optional(),
	})
	.refine(({ min = 0, max = 100 }) => min < max, {
		message: "min must be lower than max (0 and 100 when omitted)",
		path: ["max"],
	})
	.refine(({ type, method }) => type !== "number" || method !== undefined, {
		message: "a number needs the method of the script that gets its value",
		path: ["method"],
	});

// Mirrors the server, so that a mistake shows before the upload.
const AlertDeclarationSchema: z.ZodType<AlertDeclaration> = z.strictObject({
	name: z.string().trim().min(1).max(100).optional(),
	entity_id: z.string().min(1).max(128),
	condition: z.enum(ALERT_CONDITIONS),
	value: z.union([z.number(), z.string().max(255), z.boolean()]),
	for_seconds: z.number().int().min(0).max(86_400).optional(),
});

const alertsSchema = z
	.array(AlertDeclarationSchema)
	.max(MAX_ALERTS_PER_DEVICE)
	.superRefine((alerts, ctx) => {
		const problem = findAlertProblem(alerts);
		if (!problem) return;
		const { index, field, message } = problem;
		ctx.addIssue({ code: "custom", path: [index, field], message });
	});

function createConfigSchemas(allowScaffoldWifi: boolean) {
	const wifiField = (
		field: "ssid" | "password",
		description: string,
	): z.ZodString => {
		const base = z.string().min(1, `wifi.${field} is required`);
		if (allowScaffoldWifi) return base;
		return base.refine(
			(s) => !s.startsWith("YOUR_"),
			`wifi.${field} is still a scaffold placeholder (YOUR_…); set it to your network's ${description}`,
		);
	};

	const deviceConfigSchema = z.object({
		className: z
			.string()
			.min(1, "'className' is required")
			.regex(
				/^[A-Za-z_$][A-Za-z0-9_$]*$/,
				"'className' must be a valid TypeScript class name (letters, digits, _, $)",
			),
		// Catches the legacy field name from older devicesdk.ts files. `z.never()`
		// rejects any provided value; `.optional()` lets `undefined` pass - so the
		// only failure mode is "user still has the old `entrypoint` key".
		entrypoint: z
			.never({
				error:
					"'entrypoint' was renamed to 'className' in @devicesdk/cli - rename it in devicesdk.ts.",
			})
			.optional(),
		main: z
			.string()
			.min(1, "'main' is required (path to the device source file)"),
		deviceType: deviceTypeSchema,
		name: z.string().optional(),
		description: z.string().optional(),
		wifi: z.object({
			ssid: wifiField("ssid", "SSID"),
			password: wifiField("password", "password"),
		}),
		// How the board connects to the server. It is written into the firmware,
		// so a change needs `devicesdk flash`.
		transport: z.enum(TRANSPORT_NAMES).optional(),
		ha: z
			.object({
				entities: z.array(HaEntityDeclarationSchema),
			})
			.optional(),
		// Alerts by value. Each deploy sends them with the script.
		alerts: alertsSchema.optional(),
	});

	const deviceSDKConfigSchema = z
		.object({
			projectId: z.string().min(1).max(32).regex(ID_SLUG_REGEX),
			devices: z.record(z.string(), deviceConfigSchema),
		})
		.superRefine((config, ctx) => {
			// `z.record` keys are arbitrary strings - validate them against the
			// same slug shape as projectId so a bad device id fails at build time
			// with a message naming the offending key instead of at deploy time.
			for (const deviceId of Object.keys(config.devices)) {
				if (!ID_SLUG_REGEX.test(deviceId)) {
					ctx.addIssue({
						code: z.ZodIssueCode.custom,
						path: ["devices", deviceId],
						message: `Device id "${deviceId}" is invalid - use lowercase letters, digits, and hyphens, starting with a letter (max 32 chars)`,
					});
				}
			}
		});

	return { deviceConfigSchema, deviceSDKConfigSchema };
}

const strictConfigSchemas = createConfigSchemas(false);
export const DeviceConfigSchema = strictConfigSchemas.deviceConfigSchema;
export const DeviceSDKConfigSchema = strictConfigSchemas.deviceSDKConfigSchema;

// Offline commands (build/test/dev) never use WiFi credentials, so they must
// work on a freshly scaffolded project before the placeholders are filled in.
const offlineConfigSchemas = createConfigSchemas(true);
export const DeviceSDKConfigSchemaWithPlaceholderWifi =
	offlineConfigSchemas.deviceSDKConfigSchema;

export type DeviceSDKConfig = z.infer<typeof DeviceSDKConfigSchema>;
export type DeviceConfig = Omit<
	z.infer<typeof DeviceConfigSchema>,
	"deviceType"
> & { deviceType: DeviceType };

export function defineConfig(config: DeviceSDKConfig): DeviceSDKConfig {
	return config;
}
