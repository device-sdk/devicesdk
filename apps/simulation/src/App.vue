<script setup lang="ts">
import { type ButtonConfig, createButtonDetector } from "@/lib/buttonEvents";
import { LocalRules } from "@/lib/localRules";
import { onMounted, onUnmounted, watch } from "vue";
import InspectorPanel from "@/components/layout/InspectorPanel.vue";
import LogDrawer from "@/components/layout/LogDrawer.vue";
import PalettePanel from "@/components/layout/PalettePanel.vue";
import SimHeader from "@/components/layout/SimHeader.vue";
import StagePanel from "@/components/layout/StagePanel.vue";
import TimelineDock from "@/components/layout/TimelineDock.vue";
import { useDeviceConnection } from "@/composables/useDeviceConnection";
import { useSimulator } from "@/composables/useSimulator";
import { usePinStateStore } from "@/stores/pinState";
import { useSimulatorStore } from "@/stores/simulator";
import { useUartStore } from "@/stores/uart";

const simulator = useSimulatorStore();
const pinState = usePinStateStore();
const uart = useUartStore();

const { handleDeviceCommand } = useSimulator();
const {
	status: connectionStatus,
	isDevMode,
	availableDevices,
	reconnecting,
	detectDevMode,
	connect,
	sendEvent,
} = useDeviceConnection();

function handleDeviceChange(deviceId: string) {
	simulator.setDevice(deviceId);
	if (simulator.isDevMode) {
		connect(deviceId, handleDeviceCommand);
	}
}

watch(connectionStatus, (status) => simulator.setConnectionStatus(status));
watch(isDevMode, (dev) => {
	simulator.isDevMode = dev;
});
watch(availableDevices, (devices) => {
	simulator.availableDevices = [...devices];
});

const buttons = new WeakMap<ButtonConfig, (level: "high" | "low") => void>();

// Forward digital-input pin state changes to the firmware when monitoring is enabled.
const stopDigitalWatch = pinState.onDigitalChange((gpio, _old, next) => {
	if (simulator.connectionStatus !== "connected") return;
	const s = pinState.get(gpio);
	if (s.mode !== "digital_input") return;
	if (!s.monitoring?.enabled) return;
	const { button } = s.monitoring;
	if (button) {
		let detector = buttons.get(button);
		if (!detector) {
			detector = createButtonDetector(button, (event) =>
				sendEvent({
					type: "button_event",
					id: crypto.randomUUID(),
					payload: { pin: gpio, event },
				}),
			);
			buttons.set(button, detector);
		}
		detector(next);
		return;
	}
	sendEvent({
		type: "gpio_state_changed",
		id: crypto.randomUUID(),
		payload: { pin: gpio, state: next },
	});
});

uart.onData((port, data) => {
	if (simulator.connectionStatus !== "connected") return;
	sendEvent({
		type: "uart_data",
		id: crypto.randomUUID(),
		payload: { port, data, text: "" },
	});
});

let localRules: LocalRules | undefined;
watch(
	() => pinState.localRules,
	(rules) => {
		localRules?.stop();
		localRules = new LocalRules(rules, {
			isHigh: (pin) => {
				const s = pinState.get(pin);
				return s.mode === "pwm_output" || s.digitalState === "high";
			},
			set: (pin, state, rule) => {
				pinState.setMode(pin, "digital_output");
				pinState.setDigital(pin, state);
				simulator.addLog(
					`Local rule ${rule}: GPIO ${pin} → ${state.toUpperCase()}`,
					"configure_local_rules",
				);
				if (simulator.connectionStatus !== "connected") return;
				sendEvent({
					type: "local_rule",
					id: crypto.randomUUID(),
					payload: { rule, pin, state },
				});
			},
		});
	},
);
const stopRuleWatch = pinState.onDigitalChange((gpio, _old, next) =>
	localRules?.digitalChanged(gpio, next),
);
watch(
	() => pinState.localRules.map(({ when }) => pinState.get(when.pin).analog),
	() => {
		for (const { when } of pinState.localRules) {
			const { analog } = pinState.get(when.pin);
			if (analog) localRules?.analogChanged(when.pin, analog.raw);
		}
	},
	{ deep: true },
);

onUnmounted(() => {
	stopDigitalWatch();
	stopRuleWatch();
	localRules?.stop();
});

onMounted(async () => {
	const devMode = await detectDevMode();
	simulator.isDevMode = devMode;
	simulator.availableDevices = [...availableDevices.value];
	if (devMode && availableDevices.value.length > 0) {
		const first = availableDevices.value[0];
		simulator.setDevice(first);
		connect(first, handleDeviceCommand);
		simulator.addLog(`Dev mode: connecting to ${first}...`);
	}
});
</script>

<template>
	<div class="flex flex-col h-screen bg-background text-foreground">
		<SimHeader @device-change="handleDeviceChange" />
		<div
			v-if="reconnecting"
			class="px-4 py-1.5 text-xs font-medium border-b border-yellow-400/30 bg-yellow-400/10 text-yellow-700 dark:text-yellow-300"
		>
			Local server restarted — reconnecting…
		</div>
		<main
			class="flex-1 grid overflow-hidden"
			style="grid-template-columns: 240px 1fr 320px"
		>
			<PalettePanel />
			<StagePanel />
			<InspectorPanel />
		</main>
		<TimelineDock />
		<LogDrawer />
	</div>
</template>
