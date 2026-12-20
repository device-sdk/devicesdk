import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import EnvVarsPanel from "@/components/EnvVarsPanel.vue";

const listMock = vi.fn();
const setMock = vi.fn();
const deleteMock = vi.fn();

vi.mock("@/services/api.service", () => ({
  envVarService: {
    list: (...args: unknown[]) => listMock(...args),
    set: (...args: unknown[]) => setMock(...args),
    delete: (...args: unknown[]) => deleteMock(...args),
  },
}));

const quasarStubs = {
  "q-input": {
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template:
      '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  "q-checkbox": {
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template:
      '<input type="checkbox" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />',
  },
  "q-form": {
    emits: ["submit"],
    template: '<form @submit.prevent="$emit(\'submit\')"><slot /></form>',
  },
  "q-table": {
    props: ["rows"],
    template:
      '<div><div v-for="(row, i) in rows" :key="i"><slot name="body" v-bind="{ row }" /></div><slot name="no-data" /></div>',
  },
  "q-tr": { template: "<div><slot /></div>" },
  "q-td": { template: "<span><slot /></span>" },
  "q-chip": { template: "<span><slot /></span>" },
  "q-btn": { template: "<button><slot /></button>" },
  "q-banner": { template: "<div><slot /></div>" },
};

const mountPanel = () =>
  mount(EnvVarsPanel, {
    props: { projectId: "demo" },
    global: { stubs: quasarStubs },
  });

describe("EnvVarsPanel", () => {
  beforeEach(() => {
    listMock.mockReset();
    setMock.mockReset();
    deleteMock.mockReset();
  });

  it("never renders stored values even if a payload contains one", async () => {
    listMock.mockResolvedValue([
      {
        key: "API_KEY",
        updated_at: 1700000000000,
        secret: true,
        // A malicious/stale server must not leak through the dashboard either.
        value: "top-secret-dummy",
      },
      { key: "REGION", updated_at: 1700000000000, secret: false },
    ]);
    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.text()).toContain("API_KEY");
    expect(wrapper.text()).toContain("REGION");
    expect(wrapper.text()).toContain("••••••••");
    expect(wrapper.text()).toContain("Secret");
    expect(wrapper.text()).not.toContain("top-secret-dummy");
  });

  it("saves a new variable with the secret flag and clears the value input", async () => {
    listMock.mockResolvedValue([]);
    setMock.mockResolvedValue({
      count: 1,
      keys: ["DB_PASSWORD"],
      secret_keys: ["DB_PASSWORD"],
    });
    const wrapper = mountPanel();
    await flushPromises();

    const inputs = wrapper.findAll("input");
    await inputs[0]!.setValue("DB_PASSWORD");
    await inputs[1]!.setValue("s3cret-value");
    await inputs[2]!.setValue(true);
    await wrapper.find("form").trigger("submit");
    await flushPromises();

    expect(setMock).toHaveBeenCalledWith(
      "demo",
      { DB_PASSWORD: "s3cret-value" },
      { DB_PASSWORD: true },
    );
    expect((inputs[1]!.element as HTMLInputElement).value).toBe("");
  });
});
