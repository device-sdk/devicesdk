import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import DeviceMethodsPanel from "@/components/DeviceMethodsPanel.vue";
import DeviceWebhooksPanel from "@/components/DeviceWebhooksPanel.vue";
import { parseArguments } from "@/lib/parseValue";

const mocks = vi.hoisted(() => ({ methods: vi.fn(), call: vi.fn(), hooks: vi.fn(), create: vi.fn() }));
vi.mock("@/services/api.service", () => ({
  methodService: { list: mocks.methods, call: mocks.call },
  webhookService: { list: mocks.hooks, create: mocks.create },
}));

const slot = { template: "<div><slot /></div>" };
const global = {
  stubs: {
    "q-banner": slot,
    "q-list": slot,
    "q-item": slot,
    "q-item-section": slot,
    "q-item-label": slot,
    "q-form": slot,
    "q-select": slot,
    "q-space": slot,
    "q-btn": slot,
    "q-input": {
      props: ["modelValue"],
      emits: ["update:modelValue"],
      template:
        '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
    },
  },
};
const props = { projectId: "home", deviceId: "lamp" };

describe("device control", () => {
  it("runs a method with its arguments and shows the result or the error", async () => {
    mocks.methods.mockResolvedValue({
      available: true,
      methods: [
        { name: "setLevel", params: "level, time = 1" },
        { name: "off", params: "" },
      ],
    });
    const wrapper = mount(DeviceMethodsPanel, { props, global });
    await flushPromises();
    expect(wrapper.emitted("loaded")).toEqual([[["setLevel", "off"]]]);

    mocks.call.mockResolvedValueOnce({ level: 0.5 });
    await wrapper.get('input[placeholder="level, time = 1"]').setValue("0.5, 2");
    await wrapper.findAll("form")[0]!.trigger("submit");
    await flushPromises();
    expect(mocks.call).toHaveBeenCalledWith("home", "lamp", "setLevel", [0.5, 2]);
    expect(wrapper.text()).toContain('"level": 0.5');

    mocks.call.mockRejectedValueOnce(new Error("Device not connected"));
    await wrapper.findAll("form")[1]!.trigger("submit");
    await flushPromises();
    expect(mocks.call).toHaveBeenLastCalledWith("home", "lamp", "off", []);
    expect(wrapper.text()).toContain("Device not connected");
  });

  it("lists webhooks with a full URL", async () => {
    mocks.hooks.mockResolvedValue([
      { id: "abc", method: "onPush", path: "/v1/hooks/abc", created_at: 1, last_used_at: null },
    ]);
    const wrapper = mount(DeviceWebhooksPanel, {
      props: { ...props, methods: ["onPush"] },
      global,
    });
    await flushPromises();
    expect(wrapper.text()).toContain(`${window.location.origin}/v1/hooks/abc`);
    expect(wrapper.text()).toContain("never used");
  });

  it("parses arguments", () => {
    expect(parseArguments("")).toEqual([]);
    expect(parseArguments('0.5, "a,b", {"r": 1}')).toEqual([0.5, "a,b", { r: 1 }]);
    expect(parseArguments("on, 3, true")).toEqual(["on", 3, true]);
  });
});
