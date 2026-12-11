import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
	projectId: "esp32c61-led-blink",
	devices: {
		c61: {
			className: "LedBlinkC61",
			main: "./src/devices/led.ts",
			deviceType: "esp32c61",
			name: "ESP32-C61 LED",
			wifi: {
				ssid: "YOUR_WIFI_SSID",
				password: "YOUR_WIFI_PASSWORD",
			},
		},
	},
});
