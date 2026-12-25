const rule = (color: string, scope: string[]) => ({
  scope,
  settings: { foreground: `var(--nb-code-${color})` },
});

/**
 * Colours of the code blocks. They are CSS variables of globals.css, so one
 * theme serves light and dark. The dashboard's editor uses the same colours.
 */
export const codeTheme = {
  name: "devicesdk",
  type: "light" as const,
  colors: {
    "editor.foreground": "var(--nb-code-text)",
    "editor.background": "var(--nb-code-bg)",
  },
  settings: [
    rule("comment", ["comment", "punctuation.definition.comment"]),
    rule("keyword", [
      "keyword",
      "storage",
      "storage.type",
      "storage.modifier",
      "variable.language.this",
      "entity.name.tag",
    ]),
    rule("string", ["string", "punctuation.definition.string", "markup.inserted"]),
    rule("constant", [
      "constant",
      "support.constant",
      "variable.other.constant",
      "variable.other.enummember",
      "support.type.property-name",
      "entity.other.attribute-name",
      "constant.other.option",
    ]),
    rule("function", [
      "entity.name.function",
      "support.function",
      "entity.name.type",
      "entity.name.class",
      "entity.other.inherited-class",
      "support.class",
      "support.type",
    ]),
    rule("text", [
      "keyword.operator.type",
      "punctuation",
      "meta.brace",
      "variable",
      "variable.parameter",
      "string.unquoted.argument.shell",
      "meta.template.expression",
    ]),
  ],
};
