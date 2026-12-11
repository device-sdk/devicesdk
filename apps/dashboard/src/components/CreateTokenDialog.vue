<template>
  <q-dialog
    :model-value="modelValue"
    :persistent="!!newToken && !copied"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <q-card class="dialog-card" style="min-width: 600px; max-width: 700px">
      <q-card-section class="dialog-header row items-center q-pb-md">
        <div>
          <div class="text-h5 text-weight-bold">Create API Token</div>
          <div class="text-caption text-grey-7 q-mt-xs">
            {{ newToken ? "Save this token securely — it won't be shown again" : 'Generate a new API token for programmatic access' }}
          </div>
        </div>
        <q-space />
        <q-btn
          icon="close"
          flat
          round
          dense
          class="close-btn"
          aria-label="Close"
          @click="attemptClose"
        />
      </q-card-section>

      <q-separator />

      <q-form v-if="!newToken" @submit="createToken" class="q-pa-lg">
        <div class="info-banner q-mb-lg">
          <q-icon name="info" size="24px" color="primary" class="q-mr-md" />
          <div>
            <div class="text-weight-medium">What are API tokens?</div>
            <div class="text-caption text-grey-7">API tokens allow you to authenticate API requests without using your password.</div>
          </div>
        </div>

        <div class="q-gutter-md q-mb-md">
          <q-input
            v-model="description"
            label="Description"
            placeholder="Describe what this token is used for"
            autofocus
            autogrow
            outlined
            dense
            maxlength="200"
          />

          <div class="scope-field">
            <div class="text-subtitle2 text-weight-medium q-mb-xs">Token scopes</div>
            <div class="text-caption text-grey-7 q-mb-sm">
              Choose what this token can do. Read + write are selected by default;
              hardware and admin are more powerful.
            </div>
            <label
              v-for="option in scopeOptions"
              :key="option.value"
              class="scope-option"
              :class="{ 'scope-option--danger': option.danger }"
            >
              <input
                v-model="selectedScopes"
                type="checkbox"
                class="scope-checkbox"
                :value="option.value"
                :data-scope="option.value"
              />
              <span class="scope-text">
                <span class="text-weight-medium font-mono">{{ option.label }}</span>
                <span class="text-caption text-grey-7"> - {{ option.description }}</span>
                <span v-if="option.warning" class="scope-warning">
                  <q-icon name="warning" size="14px" class="q-mr-xs" />{{ option.warning }}
                </span>
              </span>
            </label>
            <div v-if="selectedScopes.length === 0" class="text-caption text-negative">
              Select at least one scope.
            </div>
          </div>

          <q-toggle
            v-model="managed"
            label="Managed token"
            color="primary"
            dense
            keep-color
            :false-value="false"
            :true-value="true"
          >
            <q-tooltip>Mark as managed if provisioned by the platform or automation</q-tooltip>
          </q-toggle>
        </div>

        <q-separator class="q-mb-md" />

        <q-card-actions align="right" class="q-px-none">
          <q-btn
            outline
            label="Cancel"
            color="grey-7"
            v-close-popup
            style="min-width: 120px"
          />
          <q-btn
            unelevated
            label="Generate Token"
            color="primary"
            type="submit"
            :loading="creating"
            :disable="selectedScopes.length === 0"
            icon-right="vpn_key"
            class="create-btn"
            style="min-width: 150px"
          />
        </q-card-actions>
      </q-form>

      <div v-else class="q-pa-lg">
        <div class="success-banner q-mb-lg">
          <q-icon name="check_circle" size="32px" color="positive" />
          <div class="q-ml-md">
            <div class="text-h6 text-weight-bold">Token Created Successfully!</div>
            <div class="text-caption text-grey-7">Make sure to copy it now — you won't see it again</div>
          </div>
        </div>

        <div class="token-section q-mb-lg">
          <div class="text-subtitle2 text-weight-medium q-mb-sm">
            <q-icon name="vpn_key" class="q-mr-xs" /> Your API Token
          </div>
          <div class="token-display">
            <q-input
              :model-value="newToken"
              readonly
              outlined
              dense
              class="font-mono"
            />
            <q-btn
              unelevated
              color="primary"
              icon="content_copy"
              label="Copy"
              aria-label="Copy token to clipboard"
              @click="copyToClipboard(newToken, 'token')"
            />
          </div>
          <div v-if="!copied" class="text-caption text-warning q-mt-sm">
            <q-icon name="warning" size="14px" class="q-mr-xs" />
            Copy this token before closing — it can't be retrieved later.
          </div>
        </div>

        <div class="code-section q-mb-lg">
          <div class="text-subtitle2 text-weight-medium q-mb-sm">
            <q-icon name="code" class="q-mr-xs" /> Example Usage
          </div>
          <div class="code-block">
            <pre class="code-content font-mono">{{ codeSnippet }}</pre>
            <q-btn
              flat
              color="primary"
              icon="content_copy"
              size="sm"
              class="copy-code-btn"
              aria-label="Copy code snippet"
              @click="copyToClipboard(codeSnippet, 'snippet')"
            >
              <q-tooltip>Copy code</q-tooltip>
            </q-btn>
          </div>
        </div>

        <q-separator class="q-mb-md" />

        <q-card-actions align="right" class="q-px-none">
          <q-btn
            unelevated
            label="Done"
            color="primary"
            class="create-btn"
            style="min-width: 150px"
            @click="attemptClose"
          />
        </q-card-actions>
      </div>
    </q-card>
  </q-dialog>
</template>

<script setup lang="ts">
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
      position: 'top',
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
      position: 'top',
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
      position: 'top',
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
      position: 'top',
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
.dialog-card {
  border-radius: var(--radius-lg);
  overflow: hidden;
}

.dialog-header {
  padding: 1.25rem 1.5rem;
  border-bottom: 1px solid var(--border);
}

.close-btn {
  color: var(--foreground-muted);

  &:hover {
    color: var(--foreground);
    background: var(--accent);
  }
}

.info-banner {
  display: flex;
  align-items: center;
  background: var(--background-secondary);
  border: 1px solid var(--border);
  border-left: 3px solid var(--primary);
  padding: 1rem;
  border-radius: var(--radius);
}

.scope-field {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 0.75rem 1rem;
}

.scope-option {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  padding: 0.35rem 0;
  cursor: pointer;
  font-size: 0.875rem;
}

.scope-option--danger .scope-text > .text-weight-medium {
  color: var(--warning, #f59e0b);
}

.scope-checkbox {
  margin-top: 0.25rem;
  accent-color: var(--primary);
  width: 16px;
  height: 16px;
}

.scope-text {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.scope-warning {
  color: var(--warning, #b45309);
  font-size: 0.75rem;
}

.success-banner {
  display: flex;
  align-items: center;
  background: var(--background-secondary);
  border: 1px solid var(--border);
  border-left: 3px solid var(--success);
  padding: 1.25rem;
  border-radius: var(--radius);
}

.token-section,
.code-section {
  background: var(--background-secondary);
  padding: 1.25rem;
  border-radius: var(--radius);
  border: 1px solid var(--border);
}

.token-display {
  display: flex;
  gap: 0.5rem;

  :deep(.q-input) {
    flex: 1;
  }
}

.code-block {
  position: relative;
  background: hsl(240, 10%, 10%);
  border-radius: var(--radius);
  padding: 1rem;
  overflow-x: auto;
}

.code-content {
  color: hsl(0, 0%, 85%);
  margin: 0;
  font-size: 0.875rem;
  line-height: 1.6;
  white-space: pre;
}

.copy-code-btn {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
}

.font-mono {
  font-family: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace;
  font-size: 0.875rem;
}

.create-btn {
  font-weight: 500;
}
</style>
