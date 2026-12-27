import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FlashDeviceDialog from "@/components/FlashDeviceDialog.vue";

const m = vi.hoisted(() => ({
  download: vi.fn(),
  getStatus: vi.fn(),
  getWifiSetup: vi.fn(),
  flash: vi.fn(),
  requestPort: vi.fn(),
  supported: vi.fn(),
}));
vi.mock("@/services/api.service", () => ({
  firmwareService: { download: m.download },
  deviceService: { getStatus: m.getStatus, getWifiSetup: m.getWifiSetup },
}));
vi.mock("@/lib/webFlash", () => ({
  flashEsp32: m.flash,
  requestSerialPort: m.requestPort,
  webSerialSupported: m.supported,
}));

const slot = { template: "<div><slot /></div>" };
const stubs = {
  "q-dialog": slot,
  "q-card": slot,
  "q-card-section": slot,
  "q-banner": slot,
  "q-form": { emits: ["submit"], template: '<form @submit.prevent="$emit(\'submit\')"><slot /></form>' },
  "q-btn": { props: ["label"], template: "<button>{{ label }}</button>" },
  "q-btn-toggle": {
    props: ["options"],
    emits: ["update:modelValue"],
    template:
      '<div><button v-for="o in options" :key="o.value" type="button" @click="$emit(\'update:modelValue\', o.value)">{{ o.label }}</button></div>',
  },
  "q-input": {
    props: ["modelValue", "label"],
    emits: ["update:modelValue"],
    template:
      '<input :aria-label="label" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  "q-expansion-item": slot,
  "q-linear-progress": true,
  "q-spinner": true,
  "q-icon": true,
  "q-separator": true,
  "q-space": true,
};

const render = (hasScript = true, props = {}) =>
  mount(FlashDeviceDialog, {
    props: { modelValue: true, projectId: "demo", deviceId: "dev", hasScript, ...props },
    global: { stubs, directives: { "close-popup": {} } },
  });
type Wrapper = ReturnType<typeof render>;
const pick = (wrapper: Wrapper, label: string) =>
  wrapper.findAll("button").find((b) => b.text() === label)?.trigger("click");
const submit = async (wrapper: Wrapper, ssid = "home") => {
  await wrapper.get('input[aria-label="Wi-Fi name"]').setValue(ssid);
  await wrapper.get('input[aria-label="Wi-Fi password"]').setValue("secret");
  await wrapper.get('input[aria-label="Server address"]').setValue("devicesdk.local:8080");
  await wrapper.get("form").trigger("submit");
  await flushPromises();
};
const settings = { ssid: "home", pass: "secret", host: "devicesdk.local:8080" };

describe("FlashDeviceDialog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    m.supported.mockReturnValue(true);
    m.requestPort.mockResolvedValue({});
    m.getStatus.mockResolvedValue({ connected: true, connected_since: 1 });
    m.getWifiSetup.mockResolvedValue({ network: "DeviceSDK-dev", password: "abc" });
    m.download.mockResolvedValue(new ArrayBuffer(4));
    m.flash.mockImplementation(async (_port, o) => {
      await o.getFirmware("esp32c61");
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("flashes an ESP32 and reports only the new connection as online", async () => {
    const wrapper = render();
    await submit(wrapper);
    expect(m.download).toHaveBeenCalledWith("demo", "dev", { device_type: "esp32c61", ...settings });
    // The server still reports the connection from before the flash.
    await vi.advanceTimersByTimeAsync(3000);
    expect(wrapper.text()).toContain("Waiting for the device");
    m.getStatus.mockResolvedValue({ connected: true, connected_since: 2 });
    await vi.advanceTimersByTimeAsync(3000);
    expect(wrapper.text()).toContain("The device is online");
  });

  it("offers MQTT only when the server has it", async () => {
    expect(render().text()).not.toContain("MQTT");
    const wrapper = render(true, { mqttPort: 8883 });
    expect(wrapper.text()).toContain("port 8883");
    await pick(wrapper, "MQTT");
    await submit(wrapper);
    expect(m.download).toHaveBeenCalledWith("demo", "dev", {
      device_type: "esp32c61",
      ...settings,
      transport: "mqtt",
    });
  });

  it("shows what to check when the device never connects, and keeps looking", async () => {
    const wrapper = render();
    await submit(wrapper);
    await vi.advanceTimersByTimeAsync(130_000);
    expect(wrapper.text()).toContain("hasn't connected yet");
    expect(wrapper.text()).toContain("DeviceSDK-dev");
    m.getStatus.mockResolvedValue({ connected: true, connected_since: 2 });
    await vi.advanceTimersByTimeAsync(3000);
    expect(wrapper.text()).toContain("The device is online");
  });

  it("explains the phone setup when no Wi-Fi was given", async () => {
    const wrapper = render();
    await submit(wrapper, "");
    expect(m.download).toHaveBeenCalledWith("demo", "dev", expect.objectContaining({ ssid: "" }));
    expect(wrapper.text()).toContain("DeviceSDK-dev");
    expect(wrapper.text()).not.toContain("Waiting for the device");
  });

  it("stays on the form without an error when no port is chosen", async () => {
    m.requestPort.mockResolvedValue(null);
    const wrapper = render();
    await submit(wrapper);
    expect(m.flash).not.toHaveBeenCalled();
    expect(wrapper.find("form").exists()).toBe(true);
    expect(wrapper.find("form").text()).not.toContain("Error");
  });

  it("returns to the form with the reason when flashing fails", async () => {
    m.flash.mockRejectedValue(new Error("This board has an ESP32-S3."));
    const wrapper = render();
    await submit(wrapper);
    expect(wrapper.text()).toContain("This board has an ESP32-S3.");
    expect(wrapper.get<HTMLInputElement>('input[aria-label="Wi-Fi name"]').element.value).toBe("home");
  });

  it("downloads the UF2 for a Pico and explains BOOTSEL", async () => {
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const wrapper = render();
    await pick(wrapper, "Pico 2 W");
    await submit(wrapper);
    expect(m.requestPort).not.toHaveBeenCalled();
    expect(m.download).toHaveBeenCalledWith("demo", "dev", { device_type: "pico2-w", ...settings });
    expect(click).toHaveBeenCalledOnce();
    expect(wrapper.text()).toContain("RP2350");
  });

  it("explains the phone setup for a Pico without Wi-Fi", async () => {
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const wrapper = render();
    await pick(wrapper, "Pico W");
    await submit(wrapper, "");
    expect(m.download).toHaveBeenCalledWith("demo", "dev", expect.objectContaining({ ssid: "" }));
    expect(wrapper.text()).toContain("BOOTSEL");
    expect(wrapper.text()).toContain("DeviceSDK-dev");
  });

  it("offers the CLI when the browser has no serial access, but still serves the Pico", async () => {
    m.supported.mockReturnValue(false);
    const wrapper = render();
    expect(wrapper.text()).toContain("npx @devicesdk/cli flash dev");
    expect(wrapper.find('input[aria-label="Wi-Fi name"]').exists()).toBe(false);
    await pick(wrapper, "Pico W");
    expect(wrapper.find('input[aria-label="Wi-Fi name"]').exists()).toBe(true);
  });

  it("asks for a script first", () => {
    expect(render(false).text()).toContain("Upload a script first");
  });
});
