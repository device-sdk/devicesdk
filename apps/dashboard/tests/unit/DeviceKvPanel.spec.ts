import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DeviceKvPanel from "@/components/DeviceKvPanel.vue";

const listMock = vi.fn();
const getMock = vi.fn();

vi.mock("@/services/api.service", () => ({
  kvService: {
    list: (...args: unknown[]) => listMock(...args),
    get: (...args: unknown[]) => getMock(...args),
  },
}));

const quasarStubs = {
  "q-banner": { template: "<div><slot /><slot name=\"action\" /></div>" },
  "q-form": {
    emits: ["submit"],
    template: '<form @submit.prevent="$emit(\'submit\')"><slot /></form>',
  },
  "q-input": {
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template:
      '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  "q-btn": {
    props: ["label"],
    template: "<button>{{ label }}<slot /></button>",
  },
  "q-icon": { template: "<span />" },
  "q-table": {
    props: ["rows"],
    template:
      '<div><div v-for="(row, i) in rows" :key="i"><slot name="body" v-bind="{ row }" /></div><slot name="no-data" /></div>',
  },
  "q-tr": { template: "<div><slot /></div>" },
  "q-td": { template: "<span><slot /></span>" },
  "q-chip": { template: "<span><slot /></span>" },
  "q-dialog": { template: "<div v-if=\"modelValue\"><slot /></div>", props: ["modelValue"] },
  "q-card": { template: "<div><slot /></div>" },
  "q-card-section": { template: "<div><slot /></div>" },
  "q-separator": { template: "<hr />" },
  "q-space": { template: "<span />" },
};

const mountPanel = () =>
  mount(DeviceKvPanel, {
    props: { projectId: "demo", deviceId: "dev" },
    global: {
      stubs: quasarStubs,
      directives: { "close-popup": {} },
    },
  });

describe("DeviceKvPanel", () => {
  beforeEach(() => {
    listMock.mockReset();
    getMock.mockReset();
  });

  it("renders a read-only warning, formatted values and truncation flag", async () => {
    listMock.mockResolvedValue({
      entries: [
        {
          key: "config",
          value: '{"mode":"auto"}',
          updated_at: 1700000000000,
          truncated: false,
          value_bytes: 15,
        },
        {
          key: "big",
          value: '{"blob":"' + "x".repeat(50),
          updated_at: 1700000000000,
          truncated: true,
          value_bytes: 9000,
        },
      ],
      next_cursor: null,
      max_value_bytes: 4096,
    });
    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.text()).toContain("Read-only view");
    expect(wrapper.text()).toContain("sensitive values");
    expect(wrapper.text()).toContain("config");
    expect(wrapper.text()).toContain("Truncated (9000 bytes)");
    expect(wrapper.text()).not.toMatch(/delete|edit/i);
  });

  it("loads the next page with the cursor and filters with prefix", async () => {
    const page = {
      entries: [
        {
          key: "prefix:a",
          value: '"a"',
          updated_at: 1000,
          truncated: false,
          value_bytes: 3,
        },
      ],
      next_cursor: null,
      max_value_bytes: 4096,
    };
    listMock
      .mockResolvedValueOnce({
        entries: [],
        next_cursor: "kv1.next",
        max_value_bytes: 4096,
      })
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce(page);
    const wrapper = mountPanel();
    await flushPromises();
    const loadMore = wrapper
      .findAll("button")
      .find((b) => b.text().includes("Load more"));
    expect(loadMore).toBeDefined();
    await loadMore!.trigger("click");
    await flushPromises();
    expect(listMock).toHaveBeenLastCalledWith(
      "demo",
      "dev",
      expect.objectContaining({ cursor: "kv1.next" }),
      expect.anything(),
    );
    expect(wrapper.text()).toContain("prefix:a");

    await wrapper.find("input").setValue("prefix:");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(listMock).toHaveBeenLastCalledWith(
      "demo",
      "dev",
      expect.objectContaining({ prefix: "prefix:", cursor: undefined }),
      expect.anything(),
    );
  });
});
