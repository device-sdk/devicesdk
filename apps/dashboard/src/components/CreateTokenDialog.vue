<template>
  <q-dialog
    :model-value="modelValue"
    :persistent="!!newToken && !copied"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <q-card>
      <DialogHead :title="newToken ? 'Token Created Successfully!' : 'Create API Token'">
        {{
          newToken
            ? "Copy this token now. It won't be shown again."
            : 'API tokens authenticate API requests without your password.'
        }}
        <template #close>
          <q-btn icon="close" flat round dense aria-label="Close" @click="attemptClose" />
        </template>
      </DialogHead>

      <q-form v-if="!newToken" @submit="createToken">
        <q-card-section class="stack">
          <q-input
            v-model="description"
            label="Description"
            placeholder="Describe what this token is used for"
            autofocus
            outlined
            maxlength="200"
          />

          <fieldset class="scopes">
            <legend>Token scopes</legend>
            <label v-for="option in scopeOptions" :key="option.value" class="scope">
              <input
                v-model="selectedScopes"
                type="checkbox"
                :value="option.value"
                :data-scope="option.value"
              />
              <span>
                <span class="text-weight-medium font-mono">{{ option.label }}</span>
                <span v-if="option.warning" class="badge badge--amber q-ml-sm">{{ option.warning }}</span>
                <span class="scope__text">{{ option.description }}</span>
              </span>
            </label>
          </fieldset>
          <div v-if="selectedScopes.length === 0" class="text-negative">Select at least one scope.</div>

          <q-checkbox v-model="managed" dense label="Managed token">
            <q-tooltip>Mark as managed if provisioned by the platform or automation</q-tooltip>
          </q-checkbox>
        </q-card-section>
        <q-card-actions>
          <q-btn v-close-popup flat label="Cancel" />
          <q-btn
            unelevated
            label="Generate Token"
            color="primary"
            type="submit"
            :loading="creating"
            :disable="selectedScopes.length === 0"
          />
        </q-card-actions>
      </q-form>

      <template v-else>
        <q-card-section class="stack">
          <div>
            <div class="form-line no-wrap">
              <q-input :model-value="newToken" readonly outlined label="Your API Token" input-class="font-mono" />
              <q-btn
                unelevated
                color="primary"
                :label="copied ? 'Copied' : 'Copy'"
                aria-label="Copy token to clipboard"
                @click="copyToClipboard(newToken, 'token')"
              />
            </div>
            <div v-if="!copied" class="note note--amber q-mt-md">
              <q-icon name="warning" />
              Copy this token before closing. It can't be retrieved later.
            </div>
          </div>

          <div>
            <div class="row items-center justify-between q-mb-xs">
              <span class="text-weight-medium">Example Usage</span>
              <q-btn
                flat
                round
                dense
                icon="content_copy"
                aria-label="Copy code snippet"
                @click="copyToClipboard(codeSnippet, 'snippet')"
              />
            </div>
            <pre class="code-box">{{ codeSnippet }}</pre>
          </div>
        </q-card-section>
        <q-card-actions>
          <q-btn unelevated label="Done" color="primary" @click="attemptClose" />
        </q-card-actions>
      </template>
    </q-card>
  </q-dialog>
</template>

<script setup lang="ts">
import DialogHead from '@/components/DialogHead.vue';
import { ref, computed, watch } from 'vue';
import { useQuasar } from 'quasar';
import {
  DEFAULT_TOKEN_SCOPES,
  TOKEN_SCOPE_OPTIONS,
  type TokenScope,
} from '@/lib/tokenScopes';
import { tokenService } from '@/services/api.service';

const props = defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
  'token-created': [];
}>();

const $q = useQuasar();
const creating = ref(false);
const newToken = ref<string | null>(null);
const description = ref<string>('');
const managed = ref<boolean>(false);
const scopeOptions = TOKEN_SCOPE_OPTIONS;
const selectedScopes = ref<TokenScope[]>([...DEFAULT_TOKEN_SCOPES]);
// Tracks whether the freshly-created token has been copied at least once, so we
// can warn before the user closes and loses it forever.
const copied = ref(false);

const codeSnippet = computed(() => {
  const origin = window.location.origin;
  return `curl -X GET ${origin}/v1/user/me \\
  -H "Authorization: Bearer ${newToken.value}"`;
});

const createToken = async () => {
  if (selectedScopes.value.length === 0) {
    $q.notify({
      type: 'negative',
      message: 'Select at least one scope for the token.',
    });
    return;
  }
  try {
    creating.value = true;
    const payload: Record<string, unknown> = {};
    const trimmed = description.value.trim();
    if (trimmed) {
      payload.description = trimmed;
    }
    payload.managed = managed.value;
    payload.scopes = [...selectedScopes.value];

    const response = await tokenService.create(payload);
    newToken.value = response.token;
    copied.value = false;
    emit('token-created');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to create token';
    $q.notify({
      type: 'negative',
      message,
    });
  } finally {
    creating.value = false;
  }
};

const copyToClipboard = async (text: string, type: string) => {
  try {
    await navigator.clipboard.writeText(text);
    if (type === 'token') copied.value = true;
    $q.notify({
      type: 'positive',
      message: `${type === 'token' ? 'Token' : 'Snippet'} copied to clipboard`,
    });
  } catch {
    // Keep the token visible and the warning in place so the user can select
    // it and copy manually instead of losing it forever.
    $q.notify({
      type: 'negative',
      message:
        type === 'token'
          ? 'Failed to copy the token. Select it in the field and copy manually.'
          : 'Failed to copy the snippet.',
    });
  }
};

// Guard the close path: if a token was generated but never copied, confirm
// first since it can't be shown again.
const attemptClose = () => {
  if (newToken.value && !copied.value) {
    $q.dialog({
      title: 'Close without copying?',
      message:
        "You haven't copied your token yet. It won't be shown again after you close this dialog.",
      cancel: { label: 'Keep open', flat: true },
      ok: { label: 'Close anyway', color: 'negative', unelevated: true },
      persistent: true,
    }).onOk(() => {
      emit('update:modelValue', false);
    });
    return;
  }
  emit('update:modelValue', false);
};

watch(
  () => props.modelValue,
  (newVal) => {
    if (!newVal) {
      newToken.value = null;
      description.value = '';
      managed.value = false;
      selectedScopes.value = [...DEFAULT_TOKEN_SCOPES];
      copied.value = false;
    }
  }
);
</script>


<style scoped lang="scss">
.scopes {
  margin: 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 8px;

  legend {
    float: left;
    width: 100%;
    padding: 10px 14px;
    font-size: 13px;
    font-weight: 500;
  }
}

.scope {
  display: flex;
  clear: both;
  gap: 12px;
  padding: 10px 14px;
  border-top: 1px solid var(--border);
  cursor: pointer;

  &:hover {
    background: var(--bg-page);
  }

  input {
    flex: none;
    width: 16px;
    height: 16px;
    margin: 3px 0 0;
    accent-color: var(--solid);
  }

  &__text {
    display: block;
    color: var(--text-muted);
    font-size: 13px;
  }
}
</style>
