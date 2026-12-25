import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import CreateProjectDialog from "@/components/CreateProjectDialog.vue";

vi.mock("@/services/api.service", () => ({
  projectService: {
    create: vi.fn(),
  },
}));

describe("CreateProjectDialog", () => {
  const mountDialog = () =>
    mount(CreateProjectDialog, {
      props: {
        modelValue: true,
      },
    });

  it("renders the dialog with stepper", () => {
    const wrapper = mountDialog();
    expect(wrapper.text()).toContain("Create New Project");
    expect(wrapper.text()).toContain("Recommended: Use the CLI");
  });

  it("shows CLI recommendation on step 1", () => {
    const wrapper = mountDialog();
    expect(wrapper.text()).toContain("npx @devicesdk/cli init");
  });

  it("shows the project form after choosing to create it manually", async () => {
    const wrapper = mountDialog();
    expect(wrapper.html()).not.toContain('label="Project Slug"');
    await wrapper.get('[label="Create manually instead"]').trigger("click");
    expect(wrapper.html()).toContain('label="Project Slug"');
  });
});
