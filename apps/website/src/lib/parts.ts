import gallery from "../../../../examples/gallery/gallery.json";

export type Example = (typeof gallery.examples)[number];

/**
 * The parts that decide if you can build an automation. Resistors, power
 * supplies and what you switch (a lamp, a pump) are only in the full list.
 */
export const PARTS = [
	{ id: "board", name: "Just a board", match: /^$/ },
	{ id: "relay", name: "Relay module", match: /relay/i },
	{ id: "button", name: "Push button", match: /push button/i },
	{ id: "reed", name: "Magnetic door sensor", match: /reed switch/i },
	{ id: "pir", name: "PIR motion sensor", match: /PIR/ },
	{ id: "ldr", name: "Light-dependent resistor", match: /light-dependent/i },
	{ id: "ds18b20", name: "DS18B20 temperature", match: /DS18B20/ },
	{ id: "dht22", name: "DHT22 humidity", match: /DHT22/ },
	{ id: "bme280", name: "BME280 climate", match: /BME280/ },
	{ id: "co2", name: "MH-Z19 CO2", match: /MH-Z19/ },
	{ id: "soil", name: "Soil moisture sensor", match: /soil moisture/i },
	{ id: "float", name: "Float switches", match: /float switch/i },
	{ id: "leak", name: "Water leak sensor", match: /leak sensor/i },
	{ id: "vibration", name: "SW-420 vibration", match: /SW-420/ },
	{ id: "servo", name: "Servo motor", match: /servo/i },
	{ id: "ws2812", name: "WS2812 LED strip", match: /WS2812/ },
	{ id: "mosfet", name: "MOSFET module", match: /MOSFET/ },
	{ id: "meter", name: "Meter with pulse output", match: /pulse output/i },
] as const;

export type PartId = (typeof PARTS)[number]["id"];

/** One entry for each part that is needed, with the parts that will do. */
export function needs(example: Example): PartId[][] {
	return example.parts
		.map((text) => PARTS.filter((part) => part.match.test(text)).map((part) => part.id))
		.filter((ids) => ids.length > 0);
}

export function missing(example: Example, owned: PartId[]): number {
	return needs(example).filter((ids) => !ids.some((id) => owned.includes(id))).length;
}

export { gallery };
