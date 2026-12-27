import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reactive } from "vue";
import PanelCardDialog from "@/components/panel/PanelCardDialog.vue";
import PanelCardView from "@/components/panel/PanelCardView.vue";
import ProjectPanel from "@/components/panel/ProjectPanel.vue";
import { cardTitle, type DeviceFeed, formatPanelValue, isOn } from "@/lib/panelCards";
import type { PanelCard } from "@/services/api.service";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  call: vi.fn(),
  list: vi.fn(),
  getLatest: vi.fn(),
}));
vi.mock("@/services/api.service", () => ({
  panelService: { get: mocks.get, set: mocks.set },
  methodService: { call: mocks.call, list: mocks.list },
  stateService: { getLatest: mocks.getLatest },
}));
vi.mock("@/components/panel/PanelChart.vue", () => ({ default: { template: "<div />" } }));
vi.mock("@/components/panel/PanelDeviceFeed.vue", () => ({ default: { template: "<i />" } }));

const slot = { template: "<div><slot /></div>" };
const input = {
  props: ["modelValue"],
  emits: ["update:modelValue"],
  template: '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
};
const stubs = {
  "q-dialog": { props: ["modelValue"], template: '<div v-if="modelValue"><slot /></div>' },
  "q-card": slot,
  "q-card-section": slot,
  "q-card-actions": slot,
  "q-form": { emits: ["submit"], template: "<form @submit.prevent=\"$emit('submit')\"><slot /></form>" },
  "q-input": input,
  "q-select": input,
  "q-btn": { props: ["label"], template: "<button>{{ label }}</button>" },
  "q-toggle": {
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template: '<button role="switch" @click="$emit(\'update:modelValue\', !modelValue)">{{ modelValue }}</button>',
  },
  "q-icon": true,
};
const global = { stubs, directives: { "close-popup": {} } };

const light: PanelCard = { type: "switch", device: "lamp", entity: "on", method: "setOn" };
const heat: PanelCard = { type: "value", device: "stove", entity: "temperature", unit: "°C" };
const feed = (values: Record<string, unknown>, online = true): DeviceFeed => ({
  online,
  values: new Map(Object.entries(values).map(([id, value]) => [id, { value, at: 1 }])),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.set.mockResolvedValue(undefined);
  mocks.call.mockResolvedValue(null);
  mocks.getLatest.mockResolvedValue([]);
  mocks.list.mockResolvedValue({ available: true, methods: [] });
});

it("formats what the cards show", () => {
  expect(formatPanelValue(21.456, "°C")).toBe("21.46 °C");
  expect(formatPanelValue(false)).toBe("Off");
  expect(formatPanelValue(undefined, "°C")).toBe("-");
  expect([isOn("HIGH"), isOn(1), isOn("low"), isOn(undefined)]).toEqual([true, true, false, false]);
  expect(cardTitle(heat)).toBe("temperature");
  expect(cardTitle({ ...heat, title: "Oven" })).toBe("Oven");
});

describe("PanelCardView", () => {
  const render = (card: PanelCard, feeds: Record<string, DeviceFeed>) =>
    mount(PanelCardView, {
      props: { projectId: "home", card, feeds: reactive(feeds), devices: ["lamp", "stove"] },
      global,
    });

  it("a switch calls its method, and shows the choice until the device answers", async () => {
    const wrapper = render(light, { lamp: feed({ on: false }) });
    expect(wrapper.text()).toContain("Off");
    await wrapper.get('[role="switch"]').trigger("click");
    await flushPromises();
    expect(mocks.call).toHaveBeenCalledWith("home", "lamp", "setOn", [true]);
    expect(wrapper.text()).toContain("On");
    await wrapper.setProps({ feeds: { lamp: feed({ on: false }) } });
    expect(wrapper.text()).toContain("Off");
  });

  it("goes back when the call fails", async () => {
    mocks.call.mockRejectedValue(new Error("boom"));
    const wrapper = render(light, { lamp: feed({ on: false }) });
    await wrapper.get('[role="switch"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Off");
  });

  it("says when a device is offline or gone", () => {
    expect(render(heat, { stove: feed({ temperature: 20 }, false) }).text()).toMatch(/Offline.*20 °C/);
    expect(render({ ...heat, device: "old" }, {}).text()).toContain("No such device");
  });
});

describe("ProjectPanel", () => {
  const render = async (cards: PanelCard[]) => {
    mocks.get.mockResolvedValue(cards);
    const wrapper = mount(ProjectPanel, { props: { projectId: "home", devices: ["lamp", "stove"] }, global });
    await flushPromises();
    return wrapper;
  };

  it("moves and deletes cards, and undoes a change that was not saved", async () => {
    const wrapper = await render([light, heat]);
    await wrapper.findAll("button").find((b) => b.text() === "Edit")?.trigger("click");
    await wrapper.get('[aria-label="Move on forward"]').trigger("click");
    expect(mocks.set).toHaveBeenLastCalledWith("home", [heat, light]);
    await flushPromises();
    mocks.set.mockRejectedValue(new Error("offline"));
    await wrapper.get('[aria-label="Delete on"]').trigger("click");
    expect(mocks.set).toHaveBeenLastCalledWith("home", [heat]);
    await flushPromises();
    expect(wrapper.text()).toContain("The panel was not saved: offline");
    expect(wrapper.findAll("article")).toHaveLength(2);
  });
});

describe("PanelCardDialog", () => {
  it("makes a card from the form", async () => {
    const wrapper = mount(PanelCardDialog, {
      props: { modelValue: true, projectId: "home", devices: ["lamp"] },
      global,
    });
    await flushPromises();
    expect(mocks.getLatest).toHaveBeenCalledWith("home", "lamp");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("save")).toBeUndefined();
    await wrapper.get('[data-testid="card-entity"]').setValue("temperature");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("save")).toEqual([[{ type: "value", device: "lamp", entity: "temperature" }]]);
  });

  it("starts with the card that is changed", async () => {
    const card: PanelCard = { type: "button", device: "lamp", method: "fade", args: [0.5, "slow"] };
    const wrapper = mount(PanelCardDialog, {
      props: { modelValue: true, projectId: "home", devices: ["lamp"], card },
      global,
    });
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("save")).toEqual([[card]]);
  });
});
