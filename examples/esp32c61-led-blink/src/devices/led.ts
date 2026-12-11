/**
 * Blink the onboard addressable RGB LED (WS2812, GPIO 8) of an
 * ESP32-C61-DevKitC-1 from a DeviceSDK device script.
 *
 * Colours cycle red -> green -> blue every 500 ms at ~25% brightness.
 * The firmware uses the led_strip SPI backend on the C61 (no RMT).
 */
import { DeviceEntrypoint } from "@devicesdk/core";

const LED_PIN = 8;
const NUM_LEDS = 1;
const INTERVAL_MS = 500;
const BRIGHTNESS = 64; // ~25% of 255

const COLORS: [number, number, number][] = [
	[BRIGHTNESS, 0, 0],
	[0, BRIGHTNESS, 0],
	[0, 0, BRIGHTNESS],
];

const NAMES = ["RED", "GREEN", "BLUE"];

export class LedBlinkC61 extends DeviceEntrypoint {
	private timer: ReturnType<typeof setInterval> | null = null;
	private step = 0;
	private busy = false;

	async onDeviceConnect() {
		await this.env.DEVICE.pioWs2812Configure(LED_PIN, NUM_LEDS);
		this.step = 0;
		if (this.timer) clearInterval(this.timer);
		this.timer = setInterval(() => {
			void this.tick();
		}, INTERVAL_MS);
		console.log(
			`LED blink started: GPIO ${LED_PIN}, ${NUM_LEDS} pixel, every ${INTERVAL_MS} ms`,
		);
	}

	async onDeviceDisconnect() {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}

	private async tick() {
		if (this.busy) return;
		this.busy = true;
		const index = this.step % COLORS.length;
		try {
			await this.env.DEVICE.pioWs2812Update([COLORS[index]]);
			this.step++;
			console.log(`LED ${NAMES[index]} ${COLORS[index].join(",")}`);
		} catch (error) {
			console.error("LED update failed", error);
		} finally {
			this.busy = false;
		}
	}
}
