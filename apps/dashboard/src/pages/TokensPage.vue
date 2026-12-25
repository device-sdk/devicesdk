<template>
  <q-page class="page">
    <header class="page-header">
      <div>
        <h1 class="page-title">API Tokens</h1>
        <p class="page-subtitle">Manage API tokens for programmatic access</p>
      </div>
      <q-btn unelevated color="primary" label="Create Token" icon="add" @click="showCreateDialog = true" />
    </header>

    <ErrorNote v-if="tokensError" :retry="fetchTokens">Couldn't load API tokens: {{ tokensError }}</ErrorNote>
    <q-table
      v-else-if="tokens.length"
      :rows="tokens"
      :columns="columns"
      row-key="id"
      flat
      :rows-per-page-options="[10, 25, 50]"
      :hide-pagination="tokens.length <= 10"
    >
      <template #body="props">
        <q-tr :props="props">
          <q-td key="id" :props="props">
            <div class="text-weight-medium">
              {{ props.row.description || 'No description' }}
              <span v-if="props.row.managed" class="badge q-ml-sm">Managed</span>
            </div>
            <div class="text-muted font-mono token-chip">
              ****{{ props.row.last_four }}
              <q-tooltip>{{ props.row.id }}</q-tooltip>
            </div>
          </q-td>
          <q-td key="scopes" :props="props"><TokenScopeChips :scopes="props.row.scopes" /></q-td>
          <q-td key="created_at" :props="props" class="text-muted">
            {{ formatDate(props.row.created_at, { withTime: true }) }}
          </q-td>
          <q-td key="actions" :props="props">
            <q-btn
              flat
              round
              dense
              icon="delete"
              aria-label="Delete token"
              @click="confirmDelete(props.row.id)"
            />
          </q-td>
        </q-tr>
      </template>
    </q-table>
    <div v-else-if="loading" class="loading"><q-spinner size="24px" /></div>
    <div v-else class="card">
      <EmptyState icon="key" title="No API tokens yet">
        Create your first token to start using the DeviceSDK API
      </EmptyState>
    </div>

    <section class="section">
      <h2 class="section-title">CLI Sessions</h2>
      <p class="section-text">Active CLI login sessions on your account</p>

      <ErrorNote v-if="cliTokensError" :retry="loadCliTokens">
        Couldn't load CLI sessions: {{ cliTokensError }}
      </ErrorNote>
      <q-table
        v-else-if="cliTokens.length"
        :rows="cliTokens"
        :columns="cliColumns"
        row-key="id"
        flat
        :rows-per-page-options="[10, 25, 50]"
        :hide-pagination="cliTokens.length <= 10"
      >
        <template #body="props">
          <q-tr :props="props">
            <q-td key="created_at" :props="props">
              {{ formatDate(props.row.created_at, { withTime: true }) }}
            </q-td>
            <q-td key="last_used_at" :props="props" class="text-muted">
              {{ props.row.last_used_at ? relativeTime(props.row.last_used_at) : 'Never' }}
            </q-td>
            <q-td key="expires_at" :props="props" class="text-muted">
              {{ formatDate(props.row.expires_at) }}
            </q-td>
            <q-td key="actions" :props="props">
              <q-btn outline dense label="Revoke" @click="confirmDeleteCli(props.row.id)" />
            </q-td>
          </q-tr>
        </template>
      </q-table>
      <div v-else-if="cliLoading" class="loading"><q-spinner size="24px" /></div>
      <div v-else class="card">
        <EmptyState icon="terminal" title="No CLI sessions">
          Log in via the DeviceSDK CLI to create a session
        </EmptyState>
      </div>
    </section>

    <CreateTokenDialog v-model="showCreateDialog" @token-created="fetchTokens" />

    <q-dialog v-model="deleteDialog" persistent>
      <q-card>
        <q-card-section>
          <h2 class="dialog-title">{{ deleteType === 'cli' ? 'Revoke CLI Session?' : 'Delete Token?' }}</h2>
        </q-card-section>
        <q-card-section>
          {{
            deleteType === 'cli'
              ? 'Are you sure you want to revoke this CLI session? The CLI will need to log in again.'
              : 'Are you sure you want to delete this token? This action cannot be undone and will immediately revoke access.'
          }}
        </q-card-section>
        <q-card-actions>
          <q-btn v-close-popup flat label="Cancel" />
          <q-btn
            unelevated
            :label="deleteType === 'cli' ? 'Revoke' : 'Delete'"
            color="negative"
            :loading="deleting"
            @click="deleteToken"
          />
        </q-card-actions>
      </q-card>
    </q-dialog>
  </q-page>
</template>

<script setup lang="ts">
import EmptyState from '@/components/EmptyState.vue';
import ErrorNote from '@/components/ErrorNote.vue';
import { ref, onMounted } from 'vue';
import { useQuasar } from 'quasar';
import { formatDate, relativeTime } from '@/lib/time';
import { tokenService, type Token, type CliToken } from '@/services/api.service';
import TokenScopeChips from '@/components/TokenScopeChips.vue';
import CreateTokenDialog from '@/components/CreateTokenDialog.vue';

const $q = useQuasar();
const tokens = ref<Token[]>([]);
const cliTokens = ref<CliToken[]>([]);
const loading = ref(true);
const cliLoading = ref(true);
const tokensError = ref<string | null>(null);
const cliTokensError = ref<string | null>(null);
const deleting = ref(false);
const showCreateDialog = ref(false);
const deleteDialog = ref(false);
const tokenToDelete = ref<string | null>(null);
const deleteType = ref<'api' | 'cli'>('api');

const columns = [
  {
    name: 'id',
    label: 'Token',
    field: 'id',
    align: 'left' as const,
  },
  {
    name: 'scopes',
    label: 'Scopes',
    field: 'scopes',
    align: 'left' as const,
  },
  {
    name: 'created_at',
    label: 'Created',
    field: 'created_at',
    align: 'left' as const,
  },
  {
    name: 'actions',
    label: '',
    field: 'actions',
    align: 'right' as const,
  },
];

const cliColumns = [
  {
    name: 'created_at',
    label: 'Created',
    field: 'created_at',
    align: 'left' as const,
  },
  {
    name: 'last_used_at',
    label: 'Last Used',
    field: 'last_used_at',
    align: 'left' as const,
  },
  {
    name: 'expires_at',
    label: 'Expires',
    field: 'expires_at',
    align: 'left' as const,
  },
  {
    name: 'actions',
    label: '',
    field: 'actions',
    align: 'right' as const,
  },
];

const fetchTokens = async () => {
  try {
    loading.value = true;
    tokensError.value = null;
    tokens.value = await tokenService.getAll();
  } catch (error) {
    console.error('Error fetching tokens:', error);
    tokensError.value =
      error instanceof Error ? error.message : 'Failed to load tokens';
  } finally {
    loading.value = false;
  }
};

const loadCliTokens = async () => {
  try {
    cliLoading.value = true;
    cliTokensError.value = null;
    cliTokens.value = await tokenService.getCliTokens();
  } catch (error) {
    console.error('Error fetching CLI tokens:', error);
    cliTokensError.value =
      error instanceof Error ? error.message : 'Failed to load CLI sessions';
  } finally {
    cliLoading.value = false;
  }
};

const confirmDelete = (tokenId: string) => {
  tokenToDelete.value = tokenId;
  deleteType.value = 'api';
  deleteDialog.value = true;
};

const confirmDeleteCli = (tokenId: string) => {
  tokenToDelete.value = tokenId;
  deleteType.value = 'cli';
  deleteDialog.value = true;
};

const deleteToken = async () => {
  if (!tokenToDelete.value) return;

  try {
    deleting.value = true;
    if (deleteType.value === 'cli') {
      await tokenService.deleteCliToken(tokenToDelete.value);
      $q.notify({
        type: 'positive',
        message: 'CLI session revoked successfully',
      });
      deleteDialog.value = false;
      tokenToDelete.value = null;
      await loadCliTokens();
    } else {
      await tokenService.delete(tokenToDelete.value);
      $q.notify({
        type: 'positive',
        message: 'Token deleted successfully',
      });
      deleteDialog.value = false;
      tokenToDelete.value = null;
      await fetchTokens();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to delete token';
    $q.notify({
      type: 'negative',
      message,
    });
  } finally {
    deleting.value = false;
  }
};

onMounted(() => {
  void fetchTokens();
  void loadCliTokens();
});
</script>

