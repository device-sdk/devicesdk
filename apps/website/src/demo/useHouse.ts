import { onMounted, onUnmounted, reactive } from "vue";
import { DemoDevice } from "./engine";
import { type ScriptId, scripts } from "./scripts";

// Pins of the scripts, for a Pico W.
const MOTION = 2;
const BUTTON = 2;
const DOOR = 2;

const EVENING = 22 * 60 + 50;
const NOON = 12 * 60;
/** How long a minute of the house takes. */
const MINUTE_MS = 1500;
const TRAVEL_MS = 420;
const CAT_MS = 2600;
const GARAGE_MS = 1400;
const DAY = Date.UTC(2026, 0, 1);

export interface Message {
	id: number;
	from: "board" | "server";
	text: string;
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function useHouse() {
	const view = reactive({
		minutes: EVENING,
		online: true,
		hall: false,
		living: true,
		fridge: false,
		garage: false,
		cat: "left" as "left" | "right",
		walking: false,
		pressed: false,
		phone: "",
		script: "motion-light" as ScriptId,
		line: -1,
		trail: [] as number[],
		packet: null as { device: ScriptId; from: "board" | "server" } | null,
		messages: [] as Message[],
		status: "This is a simulated house. The scripts are the real ones from the gallery, and they run in this page.",
	});

	const isDay = () => view.minutes >= 7 * 60 && view.minutes < 20 * 60;
	let messageId = 0;
	let fridgeSince: number | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;

	/** The panel follows one script at a time: the last one that did something. */
	function focus(id: ScriptId) {
		if (view.script === id) return;
		view.script = id;
		view.line = -1;
		view.trail = [];
		view.messages = [];
	}

	function device(id: ScriptId, output: (high: boolean) => void, state: (entity: string, value: unknown) => void) {
		return new DemoDevice(scripts[id], {
			async travel(from, text) {
				if (view.script === id) view.messages = [...view.messages.slice(-2), { id: ++messageId, from, text }];
				view.packet = { device: id, from };
				await wait(TRAVEL_MS);
				if (view.packet?.device === id) view.packet = null;
			},
			atLine(line) {
				if (view.script !== id) return;
				if (view.line >= 0) view.trail.push(view.line);
				view.line = line;
			},
			idle() {
				if (view.script !== id) return;
				view.line = -1;
				view.trail = [];
			},
			output: (_pin, high) => output(high),
			analog: () => (isDay() ? 3100 : 300),
			state,
		});
	}

	const devices = {
		"motion-light": device("motion-light", (high) => { view.hall = high; }, () => {}),
		"light-switch": device("light-switch", (high) => { view.living = high; }, () => {}),
		"door-alert": device("door-alert", () => {}, (_entity, open) => {
			fridgeSince = open ? view.minutes : null;
			if (!open) view.phone = "";
		}),
		// The relay presses the button of the motor.
		"garage-door": device("garage-door", (high) => { if (high) void moveGarage(); }, () => {}),
	};
	devices["light-switch"].preset(3, "high");

	async function moveGarage() {
		view.garage = !view.garage;
		if (view.garage) await devices["garage-door"].input(DOOR, "high");
		else {
			await wait(GARAGE_MS);
			await devices["garage-door"].input(DOOR, "low");
		}
	}

	/** The clock runs only while something in the house waits for it. */
	const clockNeeded = () =>
		view.online && ((view.hall && !view.walking) || (fridgeSince !== null && !view.phone) || (view.garage && !isDay()));

	function startClock() {
		if (timer || stopped || !clockNeeded()) return;
		timer = setTimeout(async () => {
			view.minutes = (view.minutes + 1) % 1440;
			const { hall, garage, minutes } = view;
			const now = DAY + minutes * 60_000;
			if (garage && minutes === 23 * 60) focus("garage-door");
			await Promise.all(Object.values(devices).map((item) => item.minute(now)));
			if (hall && !view.hall && view.online) view.status = "Three minutes without movement, so the script turned the light off.";
			if (garage && minutes === 23 * 60 && view.online) view.status = "It is 23:00. The script found the garage open and closed it.";
			if (fridgeSince !== null && !view.phone && (minutes - fridgeSince + 1440) % 1440 >= 10) {
				view.phone = "The door is open";
				view.status = "Open for 10 minutes, so the server sent a message to your phone.";
			}
			timer = undefined;
			startClock();
		}, MINUTE_MS);
	}

	async function walkCat() {
		if (view.walking) return;
		focus("motion-light");
		const wasOn = view.hall;
		view.walking = true;
		view.cat = view.cat === "left" ? "right" : "left";
		view.status = view.online
			? "The motion sensor saw the cat."
			: "The server is off, so no script tells the light to turn on.";
		await wait(500);
		const seen = devices["motion-light"].input(MOTION, "high");
		await Promise.all([seen, wait(CAT_MS)]);
		if (view.online && view.script === "motion-light") {
			if (wasOn) view.status = "The light was on already. It stays on for three more minutes.";
			else if (view.hall) view.status = "It is dark, so the script turned the light on. Now it counts three minutes.";
			else view.status = "It is bright at noon, so the script leaves the light off.";
		}
		view.walking = false;
		await devices["motion-light"].input(MOTION, "low");
		startClock();
	}

	async function pressButton() {
		if (view.pressed) return;
		focus("light-switch");
		view.pressed = true;
		setTimeout(() => { view.pressed = false; }, 220);
		const { online } = view;
		const done = devices["light-switch"].click(BUTTON);
		view.status = online
			? "The board switched the lamp by itself, then told the server."
			: "The lamp still works. This rule is saved on the board, so it needs no server.";
		await done;
	}

	async function toggleFridge() {
		focus("door-alert");
		view.fridge = !view.fridge;
		const open = view.fridge;
		view.status = !view.online
			? "The server is off, so nobody hears about the fridge."
			: open
				? "The door sensor told the script. Leave it open for 10 minutes and you get a message."
				: "The door is closed again.";
		await devices["door-alert"].input(DOOR, open ? "high" : "low");
		startClock();
	}

	async function toggleGarage() {
		focus("garage-door");
		if (!view.online) {
			view.status = "The server is off, so your phone cannot reach the garage.";
			return;
		}
		const open = !view.garage;
		// After 23:00 the next one is tomorrow: start a new evening.
		if (open && !isDay() && view.minutes >= 23 * 60 - 3) view.minutes = EVENING;
		view.status = open
			? isDay()
				? "Your phone called setDoor on the script. The garage closes by itself at 23:00."
				: "Your phone called setDoor on the script. Now wait for 23:00."
			: "Your phone called setDoor on the script.";
		await devices["garage-door"].call("setDoor", open);
		startClock();
	}

	function toggleDay() {
		view.minutes = isDay() ? EVENING : NOON;
		if (fridgeSince !== null) fridgeSince = view.minutes;
		view.status = isDay()
			? "It is noon. The light sensor in the hall reads 3100 of 4095."
			: "It is evening. The light sensor in the hall reads 300 of 4095.";
		startClock();
	}

	async function toggleServer() {
		view.online = !view.online;
		view.messages = [];
		view.packet = null;
		if (view.online) {
			view.status = "The server is back, the scripts started again and the boards connected.";
			await Promise.all(Object.values(devices).map((item) => item.connect()));
			startClock();
		} else {
			view.status = "The server is off. Press the wall button, then call the cat.";
			fridgeSince = null;
			for (const item of Object.values(devices)) item.disconnect();
		}
	}

	onMounted(async () => {
		await Promise.all(Object.values(devices).map((item) => item.connect()));
		// One walk to show what the house does, unless the visitor was faster.
		if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
		await wait(1200);
		if (!stopped && messageId === 0 && !view.walking && view.online && !isDay()) await walkCat();
	});
	onUnmounted(() => {
		stopped = true;
		clearTimeout(timer);
	});

	return { view, isDay, walkCat, pressButton, toggleFridge, toggleGarage, toggleDay, toggleServer };
}

export type HouseView = ReturnType<typeof useHouse>["view"];
