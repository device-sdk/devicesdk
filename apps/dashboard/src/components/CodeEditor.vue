<template>
  <div ref="host" class="code-editor" />
</template>

<script setup lang="ts">
import { indentWithTab } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { lintGutter, linter, type Diagnostic } from '@codemirror/lint';
import { Compartment, EditorState } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue';
import type { ScriptProblem } from '@/services/api.service';

const props = defineProps<{
  modelValue: string;
  readonly?: boolean;
  /** Checks the text a moment after each change; its problems are underlined. */
  check?: (script: string) => Promise<ScriptProblem[]>;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const CHECK_DELAY_MS = 600;

const host = useTemplateRef<HTMLElement>('host');
const editable = new Compartment();
let view: EditorView | undefined;

function editableExtension(readonly: boolean) {
  return [EditorState.readOnly.of(readonly), EditorView.editable.of(!readonly)];
}

/** Marks the word at the position; a problem without one marks the first line. */
function toDiagnostic(state: EditorState, problem: ScriptProblem): Diagnostic {
  const line = state.doc.line(Math.min(Math.max(problem.line ?? 1, 1), state.doc.lines));
  const from = Math.min(line.from + Math.max((problem.column ?? 1) - 1, 0), line.to);
  const word = state.wordAt(from);
  const to = problem.line ? (word?.to ?? Math.min(from + 1, line.to)) : line.to;
  return { from, to, severity: 'error', message: problem.message };
}

async function lint(editor: EditorView): Promise<Diagnostic[]> {
  const script = editor.state.doc.toString();
  if (!props.check || !script.trim()) return [];
  try {
    const problems = await props.check(script);
    // The text may be another by now; CodeMirror then drops the result.
    return problems.map((problem) => toDiagnostic(editor.state, problem));
  } catch {
    // The deploy reports the same problems, so a failed check is not an error.
    return [];
  }
}

onMounted(() => {
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        basicSetup,
        keymap.of([indentWithTab]),
        javascript({ typescript: true }),
        oneDark,
        placeholder('// Enter your device script here...'),
        EditorView.contentAttributes.of({ 'aria-label': 'Device script' }),
        editable.of(editableExtension(props.readonly)),
        props.check ? [lintGutter(), linter(lint, { delay: CHECK_DELAY_MS })] : [],
        EditorView.updateListener.of((update) => {
          if (update.docChanged) emit('update:modelValue', update.state.doc.toString());
        }),
      ],
    }),
  });
});

watch(
  () => props.modelValue,
  (value) => {
    if (!view || value === view.state.doc.toString()) return;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
  },
);
watch(
  () => props.readonly,
  (value) => view?.dispatch({ effects: editable.reconfigure(editableExtension(value)) }),
);

onBeforeUnmount(() => view?.destroy());
</script>

<style scoped lang="scss">
.code-editor {
  height: 100%;
  overflow: hidden;
  border-radius: var(--radius);

  :deep(.cm-editor) {
    height: 100%;
    font-size: 0.8125rem;
  }

  :deep(.cm-scroller) {
    font-family: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace;
    line-height: 1.6;
  }
}
</style>
