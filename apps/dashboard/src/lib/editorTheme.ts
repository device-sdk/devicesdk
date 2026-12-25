import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

/** Colours of the code editor. They are tokens of app.scss, so they follow the theme. */
export const editorTheme = [
  EditorView.theme({
    '&': {
      height: '100%',
      borderRadius: 'inherit',
      backgroundColor: 'var(--bg)',
      color: 'var(--text)',
      fontSize: '13px',
    },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '20px' },
    '.cm-content': { padding: '12px 0', caretColor: 'var(--text)' },
    '.cm-cursor': { borderLeftColor: 'var(--text)' },
    '.cm-gutters': {
      backgroundColor: 'var(--bg)',
      color: 'var(--text-faint)',
      border: 'none',
    },
    '.cm-lineNumbers .cm-gutterElement': { paddingLeft: '16px' },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--bg-page)' },
    '.cm-activeLineGutter': { color: 'var(--text)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground':
      { backgroundColor: 'var(--blue-border)' },
    '.cm-selectionMatch, &.cm-focused .cm-matchingBracket': {
      backgroundColor: 'var(--bg-active)',
    },
    '.cm-placeholder': { color: 'var(--text-faint)' },
    '.cm-panels': { backgroundColor: 'var(--bg-page)', color: 'var(--text)' },
    '.cm-tooltip': {
      border: 'none',
      borderRadius: '8px',
      backgroundColor: 'var(--bg)',
      boxShadow: 'var(--shadow-menu)',
      overflow: 'hidden',
    },
    '.cm-tooltip-autocomplete ul li[aria-selected]': {
      backgroundColor: 'var(--bg-active)',
      color: 'var(--text)',
    },
  }),
  syntaxHighlighting(
    HighlightStyle.define([
      { tag: t.comment, color: 'var(--text-faint)' },
      { tag: [t.keyword, t.operator, t.modifier], color: 'var(--pink-text)' },
      { tag: [t.string, t.regexp, t.special(t.string)], color: 'var(--green-text)' },
      { tag: [t.number, t.bool, t.null, t.constant(t.name)], color: 'var(--blue-text)' },
      {
        tag: [t.function(t.variableName), t.function(t.propertyName), t.className, t.typeName],
        color: 'var(--purple-text)',
      },
    ]),
  ),
];
