import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DeviceAlertsPanel from "@/components/DeviceAlertsPanel.vue";
import { parseValue } from "@/lib/parseValue";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  delete: vi.fn(),
  getLatest: vi.fn(),
}));
vi.mock("@/services/api.service", () => ({
  alertRuleService: { list: mocks.list, create: mocks.create, delete: mocks.delete },
  stateService: { getLatest: mocks.getLatest },
}));

const slot = { template: "<div><slot /></div>" };
const input = {
  props: ["modelValue"],
  emits: ["update:modelValue"],
  template:
    '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
};
const stubs = {
  "q-banner": slot,
  "q-list": slot,
  "q-item": slot,
  "q-item-section": slot,
  "q-item-label": slot,
  "q-tooltip": true,
  "q-badge": { props: ["label"], template: "<b>{{ label }}</b>" },
  "q-select": slot,
  "q-input": input,
  "q-form": {
    emits: ["submit"],
    template: "<form @submit.prevent=\"$emit('submit')\"><slot /></form>",
  },
  "q-btn": { props: ["label"], template: "<button>{{ label }}</button>" },
};
const rule = {
  id: "r1",
  name: null,
  entity_id: "temperature",
  condition: "above",
  value: 30,
  for_seconds: 300,
  firing: true,
  fired_at: 1700000000000,
  source: "code",
  created_at: 1700000000000,
};

describe("DeviceAlertsPanel", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.list.mockResolvedValue({ rules: [rule], delivery: false });
    mocks.getLatest.mockResolvedValue([{ entity_id: "temperature", value: 20 }]);
  });

  it("shows the rules, creates one with a typed limit and deletes it", async () => {
    const wrapper = mount(DeviceAlertsPanel, {
      props: { projectId: "home", deviceId: "shed" },
      global: { stubs },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("temperature above 30 for 5 min");
    expect(wrapper.text()).toContain("Alerting");
    expect(wrapper.text()).toContain("From code");
    expect(wrapper.text()).toContain("no webhook or ntfy target");

    await wrapper.get('[data-testid="alert-entity"]').setValue("humidity");
    await wrapper.get('[data-testid="alert-limit"]').setValue("abc");
    await wrapper.get("form").trigger("submit");
    expect(mocks.create).not.toHaveBeenCalled();
    await wrapper.get('[data-testid="alert-limit"]').setValue("70.5");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(mocks.create).toHaveBeenCalledWith("home", "shed", {
      entity_id: "humidity",
      condition: "above",
      value: 70.5,
      for_seconds: 0,
    });

    await wrapper.get('[aria-label^="Delete alert"]').trigger("click");
    expect(mocks.delete).toHaveBeenCalledWith("home", "shed", "r1");
  });

  it("keeps the type of a value", () => {
    expect(["21.5", "true", "false", "open", " ", "1e999"].map(parseValue)).toEqual([
      21.5,
      true,
      false,
      "open",
      "",
      "1e999",
    ]);
  });
});
