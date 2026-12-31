import { WS_API_HOST } from '@/config/apiHost';
import { ApiError, api } from '@/lib/api';

// ============================================================================
// Pagination Helper
// ============================================================================

interface PaginatedResponse<T> {
  items: T[];
  page: number;
  per_page: number;
  has_more: boolean;
}

// Hard cap so a buggy/stale `has_more: true` can never wedge the UI in a
// permanent loading spinner while hammering the API. 100 pages × 100 items =
// 10k records, far beyond any real account.
const MAX_PAGES = 100;

async function fetchAllPages<T>(url: string, signal?: AbortSignal): Promise<T[]> {
  const all: T[] = [];
  let page = 1;
  const per_page = 100;
  let hasMore = true;
  while (hasMore) {
    const data = await api.call<ApiResponse<PaginatedResponse<T>>>(
      `${url}?page=${page}&per_page=${per_page}`,
      signal ? { signal } : undefined,
    );
    if (!data.success) throw new Error('Failed to fetch');
    if (!Array.isArray(data.result.items)) {
      throw new Error('Malformed paginated response');
    }
    all.push(...data.result.items);
    hasMore = data.result.has_more;
    page++;
    if (page > MAX_PAGES) {
      console.warn(`fetchAllPages(${url}) hit the ${MAX_PAGES}-page cap; truncating.`);
      break;
    }
  }
  return all;
}

// ============================================================================
// Types
// ============================================================================

export interface User {
  id: string;
  name?: string;
  email: string;
  picture?: string;
  verified_email: number;
  created_at: number;
  onboarding_completed: number;
  limits: {
    max_projects: number;
    max_devices_per_project: number;
    max_script_versions_per_device: number;
    max_api_tokens: number;
    max_env_vars_per_project: number;
  };
  usage: {
    projects: number;
    api_tokens: number;
  };
  server?: {
    /** This account owns the server, so it can use the backups. */
    is_owner: boolean;
    /** Port of the MQTT broker; null when MQTT is off. */
    mqtt_port: number | null;
  };
}

export type ProjectRole = 'owner' | 'edit' | 'view';

export interface ProjectMember {
  user_id: string;
  email: string;
  name: string | null;
  role: ProjectRole;
  created_at: number;
}

export interface Project {
  id: string;
  project_slug: string;
  name?: string | null;
  description?: string | null;
  created_at: number;
  updated_at?: number;
  device_count?: number;
  role: ProjectRole;
  owner_email: string;
  devices?: DeviceSummary[];
}

export interface DeviceSummary {
  device_id: string;
  name?: string | null;
  status: string;
  last_connected_at?: number | null;
}

export interface Device {
  /** What the user may do in the project. */
  role: ProjectRole;
  id: string;
  device_id: string;
  name?: string | null;
  description?: string | null;
  current_version_id?: string | null;
  firmware_version?: string | null;
  device_type?: string | null;
  last_connected_at?: number | null;
  /** Offline/error alerts silenced for this device. */
  alerts_muted?: boolean;
  /** Go back to the previous version when a new one fails after its deploy. */
  auto_rollback?: boolean;
  /** The script cannot send the device to deep sleep. */
  keep_awake?: boolean;
  created_at: number;
  updated_at: number;
}

export interface ScriptRollback {
  from_version_id: string;
  to_version_id: string;
  reason: string;
  at: number;
}

export interface DeviceLiveStatus {
  /** The last deploy failed and the server went back to the previous version. */
  rollback?: ScriptRollback | null;
  connected: boolean;
  connected_since: number | null;
  /** `websocket` or `mqtt`; null when the board is offline. */
  transport?: string | null;
  /** When a board in deep sleep should wake up. */
  sleeping_until?: number | null;
  last_connected_at: number | null;
  current_version_id: string | null;
  firmware_version: string | null;
  device_type: string | null;
}

export interface ScriptVersion {
  version_id: string;
  message?: string | null;
  is_current: boolean;
  created_at: number;
}

export interface ScriptVersionDetail {
  version_id: string;
  message?: string | null;
  script: string;
  created_at: number;
}

export interface CurrentScript {
  version_id?: string | null;
  script: string;
}

export interface Token {
  id: string;
  last_four: string;
  created_at: number;
  description?: string | null;
  managed?: boolean;
  /** Scope set granted to this token (GET /v1/tokens). Absent on pre-scopes servers. */
  scopes?: string[];
}

/**
 * Discriminated union mirroring the API's `{ success, result }` /
 * `{ success, error }` envelope. Modeling the failure arm means `result` is
 * only accessible after a `success` check - the type no longer lies about
 * `result` being present on an error response.
 */
export type ApiResponse<T> =
  | { success: true; result: T }
  | { success: false; error: string };

// ============================================================================
// User Endpoints
// ============================================================================

export interface AuthStatus {
  has_users: boolean;
  registration_enabled: boolean;
}

export const authService = {
  async status(): Promise<AuthStatus> {
    const data = await api.call<ApiResponse<AuthStatus>>('/v1/auth/status', {
      suppressAuthRedirect: true,
    });
    if (!data || !data.success) {
      throw new Error('Failed to fetch auth status');
    }
    return data.result;
  },

  async login(email: string, password: string): Promise<User> {
    try {
      const data = await api.call<ApiResponse<User>>('/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
        suppressAuthRedirect: true,
      });
      if (!data || !data.success) {
        throw new ApiError('Invalid email or password.');
      }
      return data.result;
    } catch (error) {
      // Keep the friendly message for bad credentials (401); pass the server's
      // own text through for anything else (locked accounts, rate limits, ...).
      if (error instanceof ApiError && error.status === 401) {
        throw new ApiError('Invalid email or password.', { status: 401 });
      }
      throw error;
    }
  },

  async register(email: string, password: string, name?: string): Promise<User> {
    try {
      const data = await api.call<ApiResponse<User>>('/v1/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, password, name }),
        suppressAuthRedirect: true,
      });
      if (!data || !data.success) {
        throw new ApiError('Registration failed.');
      }
      return data.result;
    } catch (error) {
      // Surface the server's specific error text (e.g. "An account with this
      // email already exists.") instead of hiding it behind a generic message.
      if (error instanceof ApiError) throw error;
      throw new ApiError('Registration failed.');
    }
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    const data = await api.call<ApiResponse<{ changed: boolean }>>('/v1/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
      // A wrong current password is a 401; the page shows the message instead
      // of bouncing to login.
      suppressAuthRedirect: true,
    });
    if (!data || !data.success) {
      throw new Error('Failed to change password');
    }
  },
};

export const userService = {
  async getMe(timeoutMs?: number): Promise<User> {
    const data = await api.call<ApiResponse<User>>('/v1/user/me', {
      suppressAuthRedirect: true,
      ...(timeoutMs != null ? { timeoutMs } : {}),
    });
    if (!data || !data.success) {
      throw new Error('Failed to fetch user');
    }
    return data.result;
  },

  async logout(): Promise<void> {
    try {
      await api.call('/v1/auth/logout', {
        method: 'POST',
      });
    } catch (error) {
      console.error('Error calling logout endpoint:', error);
    }
  },

  async deleteAccount(password: string): Promise<{ deleted: boolean }> {
    const data = await api.call<ApiResponse<{ deleted: boolean }>>('/v1/user/me', {
      method: 'DELETE',
      body: JSON.stringify({ password }),
      // A wrong password comes back as 401; suppress the redirect-to-login so
      // the page can show "Password is incorrect" instead of bouncing the user.
      suppressAuthRedirect: true,
    });
    if (!data || !data.success) {
      throw new Error('Failed to delete account');
    }
    return data.result;
  },

  async completeOnboarding(): Promise<void> {
    const data = await api.call<ApiResponse<unknown>>('/v1/user/me/onboarding', {
      method: 'PATCH',
    });
    if (!data || !data.success) {
      throw new Error('Failed to complete onboarding');
    }
  },
};

// ============================================================================
// Project Endpoints
// ============================================================================

export interface CreateProjectInput {
  project_slug: string;
  name?: string | undefined;
  description?: string | undefined;
}

export interface UpdateProjectInput {
  name?: string | undefined;
  description?: string | undefined;
}

export const projectService = {
  async getAll(signal?: AbortSignal): Promise<Project[]> {
    return fetchAllPages<Project>('/v1/projects', signal);
  },

  async getById(projectId: string, signal?: AbortSignal): Promise<Project> {
    const data = await api.call<ApiResponse<Project>>(
      `/v1/projects/${projectId}`,
      signal ? { signal } : undefined,
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch project');
    }
    return data.result;
  },

  async create(input: CreateProjectInput): Promise<Project> {
    const data = await api.call<ApiResponse<Project>>('/v1/projects', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    if (!data || !data.success) {
      throw new Error('Failed to create project');
    }
    return data.result;
  },

  async update(
    projectId: string,
    input: UpdateProjectInput
  ): Promise<Project> {
    const data = await api.call<ApiResponse<Project>>(
      `/v1/projects/${projectId}`,
      {
        method: 'PUT',
        body: JSON.stringify(input),
      }
    );
    if (!data || !data.success) {
      throw new Error('Failed to update project');
    }
    return data.result;
  },

  async delete(projectId: string): Promise<void> {
    await api.call(`/v1/projects/${projectId}`, {
      method: 'DELETE',
    });
  },
};

// ============================================================================
// Environment Variable Endpoints
// ============================================================================

export interface EnvVarSummary {
  key: string;
  updated_at: number;
  secret: boolean;
}

export type EnvSecretFlag = boolean | string[] | Record<string, boolean>;

export const envVarService = {
  async list(projectId: string, signal?: AbortSignal): Promise<EnvVarSummary[]> {
    const data = await api.call<ApiResponse<{ vars: EnvVarSummary[] }>>(
      `/v1/projects/${projectId}/env`,
      signal ? { signal } : undefined,
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch environment variables');
    }
    return data.result.vars;
  },

  async set(
    projectId: string,
    vars: Record<string, string>,
    secret?: EnvSecretFlag,
  ): Promise<{ count: number; keys: string[]; secret_keys: string[] }> {
    const data = await api.call<
      ApiResponse<{ count: number; keys: string[]; secret_keys: string[] }>
    >(`/v1/projects/${projectId}/env`, {
      method: 'PUT',
      body: JSON.stringify({ vars, ...(secret !== undefined ? { secret } : {}) }),
    });
    if (!data || !data.success) {
      throw new Error('Failed to save environment variable');
    }
    return data.result;
  },

  async delete(projectId: string, key: string): Promise<void> {
    const data = await api.call<ApiResponse<{ deleted: boolean; key: string }>>(
      `/v1/projects/${projectId}/env/${encodeURIComponent(key)}`,
      { method: 'DELETE' },
    );
    if (!data || !data.success) {
      throw new Error('Failed to delete environment variable');
    }
  },
};

// ============================================================================
// Device Endpoints
// ============================================================================

export interface CreateDeviceInput {
  device_id: string;
  name?: string | undefined;
  description?: string | undefined;
}

export interface UpdateDeviceInput {
  name?: string | undefined;
  description?: string | undefined;
  alerts_muted?: boolean | undefined;
  auto_rollback?: boolean | undefined;
  keep_awake?: boolean | undefined;
}

// ============================================================================
// Device KV
// ============================================================================

export interface KvEntry {
  key: string;
  value: string | null;
  updated_at: number;
  truncated: boolean;
  value_bytes: number;
}

export interface KvListResponse {
  entries: KvEntry[];
  next_cursor: string | null;
  max_value_bytes: number;
}

export interface KvListOptions {
  prefix?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

export const kvService = {
  async list(
    projectId: string,
    deviceId: string,
    options: KvListOptions = {},
    signal?: AbortSignal,
  ): Promise<KvListResponse> {
    const params = new URLSearchParams();
    if (options.prefix) params.set('prefix', options.prefix);
    if (options.cursor) params.set('cursor', options.cursor);
    if (options.limit != null) params.set('limit', String(options.limit));
    const qs = params.toString();
    const data = await api.call<ApiResponse<KvListResponse>>(
      `/v1/projects/${projectId}/devices/${deviceId}/kv${qs ? `?${qs}` : ''}`,
      signal ? { signal } : undefined,
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch device KV entries');
    }
    return data.result;
  },

  async get(
    projectId: string,
    deviceId: string,
    key: string,
    signal?: AbortSignal,
  ): Promise<KvEntry> {
    const data = await api.call<ApiResponse<{ entry: KvEntry; max_value_bytes: number }>>(
      `/v1/projects/${projectId}/devices/${deviceId}/kv/${encodeURIComponent(key)}`,
      signal ? { signal } : undefined,
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch KV entry');
    }
    return data.result.entry;
  },

  async set(projectId: string, deviceId: string, key: string, value: unknown): Promise<void> {
    await api.call(
      `/v1/projects/${projectId}/devices/${deviceId}/kv/${encodeURIComponent(key)}`,
      { method: 'PUT', body: JSON.stringify({ value }) },
    );
  },

  async delete(projectId: string, deviceId: string, key: string): Promise<void> {
    await api.call(
      `/v1/projects/${projectId}/devices/${deviceId}/kv/${encodeURIComponent(key)}`,
      { method: 'DELETE' },
    );
  },
};

interface CardBase {
  title?: string;
}

export const memberService = {
  async list(projectId: string): Promise<ProjectMember[]> {
    const data = await api.call<ApiResponse<{ members: ProjectMember[] }>>(
      `/v1/projects/${projectId}/members`,
    );
    if (!data.success) throw new Error('Failed to fetch the people of the project');
    return data.result.members;
  },

  /** Shares the project, or changes the role of a person. */
  async set(projectId: string, email: string, role: 'view' | 'edit'): Promise<void> {
    await api.call(`/v1/projects/${projectId}/members`, {
      method: 'PUT',
      body: JSON.stringify({ email, role }),
    });
  },

  async remove(projectId: string, userId: string): Promise<void> {
    await api.call(`/v1/projects/${projectId}/members/${userId}`, { method: 'DELETE' });
  },
};

/** A card of the Panel page of a project. */
export type PanelCard =
  | (CardBase & { type: 'value'; device: string; entity: string; unit?: string })
  | (CardBase & {
      type: 'chart';
      series: { device: string; entity: string }[];
      hours: 1 | 24 | 168;
      unit?: string;
    })
  | (CardBase & { type: 'button'; device: string; method: string; args: unknown[] })
  | (CardBase & { type: 'switch'; device: string; entity: string; method: string })
  | (CardBase & {
      type: 'slider';
      device: string;
      entity: string;
      method: string;
      min: number;
      max: number;
      step: number;
      unit?: string;
    });

export const panelService = {
  async get(projectId: string): Promise<PanelCard[]> {
    const data = await api.call<ApiResponse<{ cards: PanelCard[] }>>(`/v1/projects/${projectId}/panel`);
    if (!data || !data.success) throw new Error('Failed to fetch the panel');
    return data.result.cards;
  },

  async set(projectId: string, cards: PanelCard[]): Promise<void> {
    await api.call(`/v1/projects/${projectId}/panel`, {
      method: 'PUT',
      body: JSON.stringify({ cards }),
    });
  },
};

export interface DeviceMethod {
  name: string;
  /** The parameters as written in the script. */
  params: string;
}

/** Public methods of the deployed script. */
export const methodService = {
  async list(
    projectId: string,
    deviceId: string,
  ): Promise<{ available: boolean; methods: DeviceMethod[] }> {
    const data = await api.call<ApiResponse<{ available: boolean; methods: DeviceMethod[] }>>(
      `/v1/projects/${projectId}/devices/${deviceId}/methods`,
    );
    if (!data || !data.success) throw new Error('Failed to fetch the methods');
    return data.result;
  },

  async call(
    projectId: string,
    deviceId: string,
    method: string,
    args: unknown[],
  ): Promise<unknown> {
    const data = await api.call<ApiResponse<{ value: unknown }>>(
      `/v1/projects/${projectId}/devices/${deviceId}/call/${method}`,
      { method: 'POST', body: JSON.stringify({ args }) },
    );
    if (!data || !data.success) throw new Error('The call failed');
    return data.result.value;
  },
};

export interface DeviceWebhook {
  id: string;
  method: string;
  path: string;
  created_at: number;
  last_used_at: number | null;
}

export const webhookService = {
  async list(projectId: string, deviceId: string): Promise<DeviceWebhook[]> {
    const data = await api.call<ApiResponse<{ webhooks: DeviceWebhook[] }>>(
      `/v1/projects/${projectId}/devices/${deviceId}/webhooks`,
    );
    if (!data || !data.success) throw new Error('Failed to fetch webhooks');
    return data.result.webhooks;
  },

  /** The secret is only in this response. */
  async create(
    projectId: string,
    deviceId: string,
    method: string,
  ): Promise<DeviceWebhook & { secret: string }> {
    const data = await api.call<ApiResponse<DeviceWebhook & { secret: string }>>(
      `/v1/projects/${projectId}/devices/${deviceId}/webhooks`,
      { method: 'POST', body: JSON.stringify({ method }) },
    );
    if (!data || !data.success) throw new Error('Failed to create the webhook');
    return data.result;
  },

  async delete(projectId: string, deviceId: string, id: string): Promise<void> {
    await api.call(`/v1/projects/${projectId}/devices/${deviceId}/webhooks/${id}`, {
      method: 'DELETE',
    });
  },
};

export type AlertCondition = 'above' | 'below' | 'equals' | 'not_equals';

export interface AlertRuleInput {
  name?: string | undefined;
  entity_id: string;
  condition: AlertCondition;
  value: number | string | boolean;
  for_seconds: number;
}

export interface AlertRule extends Omit<AlertRuleInput, 'name'> {
  id: string;
  name: string | null;
  firing: boolean;
  fired_at: number | null;
  /** `code`: it came with the script, and the next deploy can change it. */
  source: 'code' | 'manual';
  created_at: number;
}

/** Alerts when a value of a device crosses a limit. */
export const alertRuleService = {
  async list(
    projectId: string,
    deviceId: string,
  ): Promise<{ rules: AlertRule[]; delivery: boolean }> {
    const data = await api.call<ApiResponse<{ rules: AlertRule[]; delivery: boolean }>>(
      `/v1/projects/${projectId}/devices/${deviceId}/alerts`,
    );
    if (!data || !data.success) throw new Error('Failed to fetch alerts');
    return data.result;
  },

  async create(projectId: string, deviceId: string, input: AlertRuleInput): Promise<AlertRule> {
    const data = await api.call<ApiResponse<AlertRule>>(
      `/v1/projects/${projectId}/devices/${deviceId}/alerts`,
      { method: 'POST', body: JSON.stringify(input) },
    );
    if (!data || !data.success) throw new Error('Failed to create the alert');
    return data.result;
  },

  async delete(projectId: string, deviceId: string, id: string): Promise<void> {
    await api.call(`/v1/projects/${projectId}/devices/${deviceId}/alerts/${id}`, {
      method: 'DELETE',
    });
  },
};

export const deviceService = {
  async getAll(projectId: string, signal?: AbortSignal): Promise<Device[]> {
    return fetchAllPages<Device>(`/v1/projects/${projectId}/devices`, signal);
  },

  async getById(projectId: string, deviceId: string, signal?: AbortSignal): Promise<Device> {
    const data = await api.call<ApiResponse<Device>>(
      `/v1/projects/${projectId}/devices/${deviceId}`,
      signal ? { signal } : undefined,
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch device');
    }
    return data.result;
  },

  async create(projectId: string, input: CreateDeviceInput): Promise<Device> {
    const data = await api.call<ApiResponse<Device>>(
      `/v1/projects/${projectId}/devices`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
    if (!data || !data.success) {
      throw new Error('Failed to create device');
    }
    return data.result;
  },

  async update(
    projectId: string,
    deviceId: string,
    input: UpdateDeviceInput
  ): Promise<Device> {
    const data = await api.call<ApiResponse<Device>>(
      `/v1/projects/${projectId}/devices/${deviceId}`,
      {
        method: 'PUT',
        body: JSON.stringify(input),
      }
    );
    if (!data || !data.success) {
      throw new Error('Failed to update device');
    }
    return data.result;
  },

  async delete(projectId: string, deviceId: string): Promise<void> {
    await api.call(`/v1/projects/${projectId}/devices/${deviceId}`, {
      method: 'DELETE',
    });
  },

  /** Replaces the Home Assistant entities. */
  async setEntities(projectId: string, deviceId: string, entities: unknown[]): Promise<void> {
    await api.call(`/v1/projects/${projectId}/devices/${deviceId}/entities`, {
      method: 'PUT',
      body: JSON.stringify({ entities }),
    });
  },

  /** The network a device opens when it cannot join its Wi-Fi. */
  async getWifiSetup(
    projectId: string,
    deviceId: string,
  ): Promise<{ network: string; password: string }> {
    const data = await api.call<ApiResponse<{ network: string; password: string }>>(
      `/v1/projects/${projectId}/devices/${deviceId}/wifi-setup`,
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch the Wi-Fi setup network');
    }
    return data.result;
  },

  /**
   * Authoritative live connection state from the device's Durable Object - the
   * same signal the project list's online/offline column reflects. Use this for
   * the detail page's status chip instead of a client-side last-seen heuristic.
   */
  async getStatus(
    projectId: string,
    deviceId: string,
    signal?: AbortSignal,
  ): Promise<DeviceLiveStatus> {
    const data = await api.call<ApiResponse<DeviceLiveStatus>>(
      `/v1/projects/${projectId}/devices/${deviceId}/status`,
      signal ? { signal } : undefined,
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch device status');
    }
    return data.result;
  },
};

// ============================================================================
// Firmware (OTA) Endpoints
// ============================================================================

export interface FirmwareRelease {
  target: string;
  version: string;
  build: number;
}

export interface DeviceFirmware {
  device_id: string;
  name: string | null;
  state: 'update_available' | 'up_to_date' | 'updating' | 'offline' | 'unsupported';
  device_type: string | null;
  firmware_version: string | null;
  update: { target: string; build: number; version: string | null; approved: boolean } | null;
  last_attempt: {
    build: number;
    status: string;
    result_code: string | null;
    updated_at: number;
  } | null;
}

export interface ProjectFirmware {
  releases: FirmwareRelease[];
  devices: DeviceFirmware[];
}

export interface FirmwareUpdateResult {
  sent: number;
  devices: { device_id: string; sent: boolean; build?: number; error?: string }[];
}

export type FlashDeviceType = 'pico-w' | 'pico2-w' | 'esp32' | 'esp32c3' | 'esp32c61' | 'esp32s3';

/** How a board connects to the server. */
export type Transport = 'websocket' | 'mqtt';

export interface FirmwareDownloadInput {
  device_type: FlashDeviceType;
  ssid: string;
  pass: string;
  /** Server address the device connects to, e.g. `devicesdk.local:8080`. */
  host: string;
  transport?: Transport;
}

export const firmwareService = {
  /**
   * Downloads an image with the Wi-Fi and server settings already in it.
   * Every call gives the device a new access token and revokes the old one.
   */
  async download(
    projectId: string,
    deviceId: string,
    input: FirmwareDownloadInput,
  ): Promise<ArrayBuffer> {
    return api.call<ArrayBuffer>(`/v1/projects/${projectId}/devices/${deviceId}/firmware`, {
      method: 'POST',
      body: JSON.stringify(input),
      responseType: 'arrayBuffer',
      timeoutMs: 120_000,
    });
  },

  async getProject(projectId: string, signal?: AbortSignal): Promise<ProjectFirmware> {
    const data = await api.call<ApiResponse<ProjectFirmware>>(
      `/v1/projects/${projectId}/ota`,
      signal ? { signal } : undefined,
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch firmware state');
    }
    return data.result;
  },

  /** Signs the cached release of a target so devices accept it. */
  async approve(target: string): Promise<void> {
    await api.call('/v1/admin/ota/sign', {
      method: 'POST',
      body: JSON.stringify({ target }),
      // The server checks the build attestation with GitHub first.
      timeoutMs: 90_000,
    });
  },

  async update(projectId: string, deviceIds: string[]): Promise<FirmwareUpdateResult> {
    const data = await api.call<ApiResponse<FirmwareUpdateResult>>(
      `/v1/projects/${projectId}/ota`,
      { method: 'POST', body: JSON.stringify({ confirm: true, device_ids: deviceIds }) },
    );
    if (!data || !data.success) {
      throw new Error('Failed to start the update');
    }
    return data.result;
  },
};

// ============================================================================
// Script Endpoints
// ============================================================================

/** A problem that prevents a deploy. Positions are 1-based. */
export interface ScriptProblem {
  message: string;
  line?: number;
  column?: number;
}

export interface UploadScriptInput {
  script: string;
  message?: string | undefined;
}

export interface UploadScriptResponse {
  version_id: string;
  device_id: string;
  message?: string | null;
  created_at: number;
}

export interface DeployVersionResponse {
  version_id: string;
  device_id: string;
  deployed_at: number;
}

export const scriptService = {
  async getCurrent(projectId: string, deviceId: string): Promise<CurrentScript> {
    const data = await api.call<ApiResponse<CurrentScript>>(
      `/v1/projects/${projectId}/devices/${deviceId}/script`
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch script');
    }
    return data.result;
  },

  async upload(
    projectId: string,
    deviceId: string,
    input: UploadScriptInput
  ): Promise<UploadScriptResponse> {
    const data = await api.call<ApiResponse<UploadScriptResponse>>(
      `/v1/projects/${projectId}/devices/${deviceId}/script`,
      {
        method: 'PUT',
        body: JSON.stringify(input),
        // The payload can be up to 1MB - give slow uplinks room without
        // hitting the 60s default timeout.
        timeoutMs: 300_000,
      }
    );
    if (!data || !data.success) {
      throw new Error('Failed to upload script');
    }
    return data.result;
  },

  /** Checks a script without deploying it. */
  async check(projectId: string, deviceId: string, script: string): Promise<ScriptProblem[]> {
    const data = await api.call<ApiResponse<{ errors: ScriptProblem[] }>>(
      `/v1/projects/${projectId}/devices/${deviceId}/script/check`,
      { method: 'POST', body: JSON.stringify({ script }) },
    );
    if (!data || !data.success) {
      throw new Error('Failed to check the script');
    }
    return data.result.errors;
  },

  async getVersions(projectId: string, deviceId: string): Promise<ScriptVersion[]> {
    const data = await api.call<ApiResponse<ScriptVersion[]>>(
      `/v1/projects/${projectId}/devices/${deviceId}/script/versions`
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch script versions');
    }
    return data.result;
  },

  async getVersion(
    projectId: string,
    deviceId: string,
    versionId: string
  ): Promise<ScriptVersionDetail> {
    const data = await api.call<ApiResponse<ScriptVersionDetail>>(
      `/v1/projects/${projectId}/devices/${deviceId}/script/versions/${versionId}`
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch script version');
    }
    return data.result;
  },

  async deployVersion(
    projectId: string,
    deviceId: string,
    versionId: string
  ): Promise<DeployVersionResponse> {
    const data = await api.call<ApiResponse<DeployVersionResponse>>(
      `/v1/projects/${projectId}/devices/${deviceId}/script/versions/${versionId}/deploy`,
      {
        method: 'POST',
        // Deploying bundles the stored script server-side; give slow servers
        // room beyond the 60s default timeout.
        timeoutMs: 300_000,
      }
    );
    if (!data || !data.success) {
      throw new Error('Failed to deploy version');
    }
    return data.result;
  },
};

// ============================================================================
// Log Endpoints
// ============================================================================

export interface DeviceLog {
  id: string;
  level: string;
  message: string;
  created_at: number;
}

export interface DeviceStatus {
  connected: boolean;
  connectedSince: number | null;
  sleepingUntil?: number | null;
  firmwareVersion?: string | null;
  deviceType?: string | null;
}

export const logService = {
  /**
   * Returns the WebSocket URL for the generic watch endpoint. Receives JSON
   * frames of the form `{ event: "status" | "log" | "state" | "history_complete", data: ... }`.
   * The browser sends the session cookie automatically on the upgrade.
   *
   * Pass `backfillLimit` to receive up to N recent log entries on connect as
   * `{ event: "log", data, replay: true }` frames followed by a single
   * `{ event: "history_complete" }` marker. Subsequent live events arrive on
   * the same socket - the dashboard uses this instead of paging the HTTP
   * `/logs` endpoint, which only returns a point-in-time snapshot.
   */
  getWatchUrl(
    projectId: string,
    deviceId: string,
    options?: { backfillLimit?: number; backfillLevel?: string },
  ): string {
    const base = `${WS_API_HOST}/v1/projects/${projectId}/devices/${deviceId}/watch`;
    const params = new URLSearchParams();
    if (options?.backfillLimit != null) {
      params.set('backfillLimit', String(options.backfillLimit));
    }
    if (options?.backfillLevel) {
      params.set('backfillLevel', options.backfillLevel);
    }
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  },
};

// ============================================================================
// Entity state (plans/014)
// ============================================================================

export interface EntityStateRow {
  entity_id: string;
  value: unknown;
  source: string;
  updated_at?: number;
  created_at?: number;
}

export const stateService = {
  /** Last-known value per entity (GET .../state). */
  async getLatest(
    projectId: string,
    deviceId: string,
    signal?: AbortSignal,
  ): Promise<EntityStateRow[]> {
    const data = await api.call<ApiResponse<{ states: EntityStateRow[] }>>(
      `/v1/projects/${projectId}/devices/${deviceId}/state`,
      signal ? { signal } : undefined,
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch device state');
    }
    return data.result.states ?? [];
  },

  /** One entity's history, ascending by time (GET .../state/:entity). */
  async getHistory(
    projectId: string,
    deviceId: string,
    entityId: string,
    opts?: { since?: number; until?: number; limit?: number; downsample?: number },
    signal?: AbortSignal,
  ): Promise<EntityStateRow[]> {
    const params = new URLSearchParams();
    if (opts?.since != null) params.set('since', String(opts.since));
    if (opts?.until != null) params.set('until', String(opts.until));
    if (opts?.limit != null) params.set('limit', String(opts.limit));
    if (opts?.downsample != null) params.set('downsample', String(opts.downsample));
    const qs = params.toString();
    const data = await api.call<
      ApiResponse<{ states: EntityStateRow[]; next_cursor: string | null }>
    >(
      `/v1/projects/${projectId}/devices/${deviceId}/state/${encodeURIComponent(entityId)}${qs ? `?${qs}` : ''}`,
      signal ? { signal } : undefined,
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch device state history');
    }
    return data.result.states ?? [];
  },
};

// ============================================================================
// Metrics Endpoints
// ============================================================================

export type MetricsWindow = '1h' | '12h' | '7d';

/** One time bucket of usage; mirrors the API's snake_case wire shape. */
export interface UsageBucket {
  ts: number;
  messages_in: number;
  messages_out: number;
  bytes_in: number;
  bytes_out: number;
  cron_fires: number;
  connected_seconds: number;
}

export type UsageTotals = Omit<UsageBucket, 'ts'>;

export interface DeviceMetrics {
  window: string;
  bucket_seconds: number;
  series: UsageBucket[];
  totals: UsageTotals;
}

export interface ProjectDeviceMetrics {
  device_id: string;
  name: string | null;
  series: UsageBucket[];
  totals: UsageTotals;
}

export interface ProjectMetrics {
  window: string;
  bucket_seconds: number;
  devices: ProjectDeviceMetrics[];
  totals: UsageTotals;
}

export const metricsService = {
  async getDevice(
    projectId: string,
    deviceId: string,
    window: MetricsWindow = '1h',
    signal?: AbortSignal,
  ): Promise<DeviceMetrics> {
    const data = await api.call<ApiResponse<DeviceMetrics>>(
      `/v1/projects/${projectId}/devices/${deviceId}/metrics?window=${window}`,
      signal ? { signal } : undefined,
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch device metrics');
    }
    return data.result;
  },

  async getProject(
    projectId: string,
    window: MetricsWindow = '12h',
    signal?: AbortSignal,
  ): Promise<ProjectMetrics> {
    const data = await api.call<ApiResponse<ProjectMetrics>>(
      `/v1/projects/${projectId}/metrics?window=${window}`,
      signal ? { signal } : undefined,
    );
    if (!data || !data.success) {
      throw new Error('Failed to fetch project metrics');
    }
    return data.result;
  },
};

// ============================================================================
// Server Backups
// ============================================================================

export interface DailyBackup {
  enabled: boolean;
  /** Hour of the day on the server, 0 to 23. */
  hour: number;
  keep: number;
  running: boolean;
  /** Encrypted with the passphrase of the owner, not with the key of the server. */
  own_passphrase: boolean;
  last_backup_id: string | null;
  last_success_at: string | null;
  next_at: string | null;
  error: string | null;
  copies: {
    target: 'folder' | 's3';
    backup_id: string | null;
    at: string | null;
    error: string | null;
  }[];
}

export const backupService = {
  async getDaily(): Promise<DailyBackup> {
    const data = await api.call<ApiResponse<{ daily: DailyBackup }>>('/v1/admin/backups');
    if (!data || !data.success) throw new Error('Failed to fetch the backups');
    return data.result.daily;
  },

  /** Answers after a few seconds even when the backup still runs. */
  async runDaily(): Promise<DailyBackup> {
    const data = await api.call<ApiResponse<{ daily: DailyBackup }>>('/v1/admin/backup/daily', {
      method: 'POST',
    });
    if (!data || !data.success) throw new Error('Failed to start the backup');
    return data.result.daily;
  },
};

// ============================================================================
// Token Endpoints
// ============================================================================

export interface CliToken {
  id: string;
  created_at: number;
  expires_at: number;
  last_used_at?: number | null;
  /** CLI tokens are admin; listed for parity with API tokens. */
  scopes?: string[];
}

export interface CreateTokenInput {
  description?: string;
  managed?: boolean;
  /** Defaults to ["read", "write"] server-side when omitted. */
  scopes?: string[];
}

export interface CreateTokenResponse {
  id: string;
  token: string;
  created_at: number;
  description?: string | null;
  managed?: boolean;
  scopes?: string[];
}

export const tokenService = {
  async getAll(): Promise<Token[]> {
    return fetchAllPages<Token>('/v1/tokens');
  },

  async create(input?: CreateTokenInput): Promise<CreateTokenResponse> {
    const data = await api.call<ApiResponse<CreateTokenResponse>>(
      '/v1/tokens',
      {
        method: 'POST',
        body: JSON.stringify(input ?? {}),
      }
    );
    if (!data || !data.success) {
      throw new Error('Failed to create token');
    }
    return data.result;
  },

  async delete(tokenId: string): Promise<void> {
    await api.call(`/v1/tokens/${tokenId}`, {
      method: 'DELETE',
    });
  },

  async getCliTokens(): Promise<CliToken[]> {
    const data = await api.call<ApiResponse<CliToken[]>>('/v1/tokens/cli');
    if (!data || !data.success) throw new Error('Failed to fetch CLI tokens');
    return data.result;
  },

  async deleteCliToken(tokenId: string): Promise<void> {
    await api.call(`/v1/tokens/cli/${tokenId}`, { method: 'DELETE' });
  },
};

// ============================================================================
// Aggregated API Service
// ============================================================================

export const apiService = {
  user: userService,
  project: projectService,
  device: deviceService,
  script: scriptService,
  token: tokenService,
  log: logService,
  metrics: metricsService,
};

// ============================================================================
// Gallery of automations
// ============================================================================

export interface ExampleSummary {
  id: string;
  title: string;
  category: string;
  description: string;
  boards: FlashDeviceType[];
  docs_url: string;
}

export interface ExampleList {
  categories: { id: string; title: string }[];
  examples: ExampleSummary[];
}

export interface ExampleDetail extends ExampleSummary {
  how: string;
  board: FlashDeviceType;
  parts: string[];
  /** `name` is the constant in the script. */
  pins: { name: string; pin: number; connect: string }[];
  wiring: string[];
  variables: { key: string; description: string; example: string }[];
  /** Other devices that the script calls. `examples` are what they can have. */
  links: { name: string; description: string; examples: string[]; device: string }[];
  entities: unknown[];
  alerts: (AlertRuleInput & { name: string })[];
  panel: PanelCard[];
  script: string;
}

export const exampleService = {
  async list(): Promise<ExampleList> {
    const data = await api.call<ApiResponse<ExampleList>>('/v1/examples');
    if (!data || !data.success) throw new Error('Failed to load the gallery');
    return data.result;
  },

  /** The script, the wiring and the panel for this board and device. */
  async get(
    id: string,
    board: FlashDeviceType,
    deviceId?: string,
    links: Record<string, string> = {},
  ): Promise<ExampleDetail> {
    const query = new URLSearchParams({
      device_type: board,
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      ...(deviceId ? { device_id: deviceId } : {}),
    });
    const chosen = Object.entries(links).map((link) => link.join(':'));
    if (chosen.length > 0) query.set('links', chosen.join(','));
    const data = await api.call<ApiResponse<ExampleDetail>>(
      `/v1/examples/${encodeURIComponent(id)}?${query}`,
    );
    if (!data || !data.success) throw new Error('Failed to load the automation');
    return data.result;
  },
};
