/** Flash size of the published image of each ESP32 chip. */
export const ESP32_RELEASES: Readonly<Record<string, "4mb" | "8mb">> = {
	esp32: "4mb",
	esp32c3: "4mb",
	esp32c61: "8mb",
	esp32s3: "4mb",
};

export const PICO_BOARDS: readonly string[] = ["pico-w", "pico2-w"];

/** Name of a board's release, e.g. "esp32-4mb", or null without one. */
export function otaTarget(deviceType: string): string | null {
	if (PICO_BOARDS.includes(deviceType)) return deviceType;
	const size = ESP32_RELEASES[deviceType];
	return size ? `${deviceType}-${size}` : null;
}

export const ESP32_TARGETS: readonly string[] = Object.entries(
	ESP32_RELEASES,
).map(([type, size]) => `${type}-${size}`);

/** Every release with an app image for updates over the network. */
export const OTA_TARGETS: readonly string[] = [
	...ESP32_TARGETS,
	...PICO_BOARDS,
];
