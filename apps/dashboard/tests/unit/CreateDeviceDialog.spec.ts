import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import CreateDeviceDialog from "@/components/CreateDeviceDialog.vue";

vi.mock("@/services/api.service", () => ({
  deviceService: {
    create: vi.fn(),
  },
}));

describe("CreateDeviceDialog", () => {
  const mountDialog = () =>
    mount(CreateDeviceDialog, {
      props: {
        modelValue: true,
        projectId: "smart-home",
      },
    });

  it("renders the dialog", () => {
    const wrapper = mountDialog();
    expect(wrapper.text()).toContain("Add Device");
    expect(wrapper.text()).toContain("Recommended: Use the CLI");
  });

  it("shows CLI config example on step 1", () => {
    const wrapper = mountDialog();
    expect(wrapper.text()).toContain("devicesdk.ts");
    expect(wrapper.text()).toContain("npx @devicesdk/cli deploy");
  });

  it("shows the device form after choosing to create it manually", async () => {
    const wrapper = mountDialog();
    expect(wrapper.html()).not.toContain('label="Device Slug"');
    await wrapper.get('[label="Create manually instead"]').trigger("click");
    expect(wrapper.html()).toContain('label="Device Slug"');
  });
});
