import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import TokenScopeChips from "@/components/TokenScopeChips.vue";

describe("TokenScopeChips", () => {
  it("renders one chip per scope", () => {
    const wrapper = mount(TokenScopeChips, {
      props: { scopes: ["read", "write", "admin"] },
    });
    const chips = wrapper.findAll(".badge");
    expect(chips.length).toBe(3);
    expect(chips.map((chip) => chip.text())).toEqual([
      "read",
      "write",
      "admin",
    ]);
    expect(wrapper.text()).not.toContain("none");
  });

  it("colours admin and hardware differently from read", () => {
    const wrapper = mount(TokenScopeChips, {
      props: { scopes: ["admin", "hardware", "read"] },
    });
    const colours = wrapper
      .findAll(".badge")
      .map((chip) => chip.classes().find((name) => name.startsWith("badge--")));
    expect(colours).toEqual(["badge--red", "badge--amber", undefined]);
  });

  it("falls back to 'none' when no scopes are reported", () => {
    const wrapper = mount(TokenScopeChips, { props: {} });
    expect(wrapper.findAll(".badge").length).toBe(0);
    expect(wrapper.text()).toContain("none");
  });
});
