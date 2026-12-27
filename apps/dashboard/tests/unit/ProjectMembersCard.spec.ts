import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, ref } from "vue";
import ProjectMembersCard from "@/components/ProjectMembersCard.vue";
import { provideProjectRole } from "@/composables/useProjectRole";
import type { ProjectRole } from "@/services/api.service";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/services/api.service", () => ({ memberService: mocks }));
vi.mock("@/composables/useAuth", () => ({ useAuth: () => ({ user: { id: "me" } }) }));
vi.mock("quasar", () => ({
  useQuasar: () => ({
    dialog: () => ({ onOk: (done: () => void) => done() }),
  }),
}));

const stubs = {
  "q-form": {
    emits: ["submit"],
    template: "<form @submit.prevent=\"$emit('submit')\"><slot /></form>",
  },
  "q-input": {
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template:
      '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  "q-select": {
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template: "<button class=\"role\" @click=\"$emit('update:modelValue', 'edit')\">{{ modelValue }}</button>",
  },
  "q-btn": {
    props: ["label"],
    template: '<button :type="$attrs.type ?? \'button\'">{{ label }}</button>',
  },
  "q-icon": true,
};

const person = (user_id: string, role: ProjectRole) => ({
  user_id,
  role,
  email: `${user_id}@example.com`,
  name: null,
  created_at: 0,
});

async function open(role: ProjectRole) {
  const left = vi.fn();
  const page = defineComponent({
    setup() {
      provideProjectRole(ref(role));
      return () => h(ProjectMembersCard, { projectId: "home", onLeft: left });
    },
  });
  const wrapper = mount(page, { global: { stubs } });
  await flushPromises();
  return { wrapper, left };
}

describe("ProjectMembersCard", () => {
  beforeEach(() => vi.resetAllMocks());

  it("lets the owner share, change the access and remove", async () => {
    mocks.list.mockResolvedValue([person("me", "owner"), person("ana", "view")]);
    const { wrapper } = await open("owner");
    expect(wrapper.text()).toContain("Owner");
    expect(wrapper.text()).not.toContain("Leave");

    await wrapper.find("input").setValue("rui@example.com");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(mocks.set).toHaveBeenCalledWith("home", "rui@example.com", "view");
    expect(wrapper.find("input").element.value).toBe("");

    await wrapper.find(".member .role").trigger("click");
    expect(mocks.set).toHaveBeenLastCalledWith("home", "ana@example.com", "edit");
    await flushPromises();
    await wrapper.find('[aria-label="Remove ana@example.com"]').trigger("click");
    expect(mocks.remove).toHaveBeenCalledWith("home", "ana");
  });

  it("keeps the email when sharing fails", async () => {
    mocks.list.mockResolvedValue([person("me", "owner")]);
    mocks.set.mockRejectedValue(new Error("No account on this server has this email."));
    const { wrapper } = await open("owner");
    await wrapper.find("input").setValue("x@example.com");
    await wrapper.find("form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("No account on this server");
    expect(wrapper.find("input").element.value).toBe("x@example.com");
  });

  it("lets another person only leave", async () => {
    mocks.list.mockResolvedValue([person("ana", "owner"), person("me", "edit"), person("rui", "view")]);
    const { wrapper, left } = await open("edit");
    expect(wrapper.find("form").exists()).toBe(false);
    const buttons = wrapper.findAll("button");
    expect(buttons.map((button) => button.text())).toEqual(["Leave"]);
    await buttons[0]!.trigger("click");
    await flushPromises();
    expect(mocks.remove).toHaveBeenCalledWith("home", "me");
    expect(left).toHaveBeenCalled();
  });
});
