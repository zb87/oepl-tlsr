import type {
  ApStatusDto,
  ApTestResultDto,
  AppSettingsDto,
  DisplayBindingDto,
  DisplayPushMode,
  DitherMode,
  HaEntitySummaryDto,
  HaStatusDto,
  HaTestResultDto,
  ImageHistoryItemDto,
  LayoutCanvasSpec,
  LayoutDisplayOverride,
  LayoutDisplayedContentDto,
  LayoutDto,
  LayoutNode,
  LayoutPreviewRequest,
  LayoutPreviewResponse,
  LayoutStyle,
  LayoutVersionDto,
  MockScenarioMeta,
  PluginLookupItem,
  PluginLookupResponse,
  PluginMeta,
  PluginRecentPlaceDto,
  Rotation,
  RunDisplayDetailDto,
  RunHistoryDto,
  ScheduleConfig,
  SelectiveRefreshMode,
  TagTriggerBindingDto,
  TagWithBindingDto,
  TilePreviewRequest,
  TilePreviewResponse,
  TriggerDto,
  TriggerHaRule,
  TriggerSource,
  UploadedImageDto,
} from '../../shared/types';

export function withApiBase(url: string): string {
  if (url.startsWith('/api/')) return `.${url}`;
  return url;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(withApiBase(url), {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed: HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  getPlugins: () => requestJson<{ plugins: PluginMeta[] }>('/api/plugins'),
  updatePluginSettings: (pluginId: string, config: Record<string, unknown>) =>
    requestJson<{ plugin: PluginMeta }>(`/api/plugins/${encodeURIComponent(pluginId)}/settings`, {
      method: 'PUT',
      body: JSON.stringify({ config }),
    }),
  lookupPluginField: (
    pluginId: string,
    payload: {
      fieldKey: string;
      query: string;
      limit?: number;
      context?: Record<string, unknown>;
      params?: Record<string, unknown>;
    },
    signal?: AbortSignal
  ) =>
    requestJson<PluginLookupResponse>(`/api/plugins/${encodeURIComponent(pluginId)}/lookup`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),
  getPluginRecents: (pluginId: string, fieldKey?: string, limit = 10) => {
    const params = new URLSearchParams();
    if (fieldKey) params.set('fieldKey', fieldKey);
    params.set('limit', String(limit));
    return requestJson<{ items: PluginRecentPlaceDto[] }>(
      `/api/plugins/${encodeURIComponent(pluginId)}/recents?${params.toString()}`
    );
  },
  recordPluginRecent: (
    pluginId: string,
    payload: {
      fieldKey: string;
      value: string;
      label?: string;
      subtitle?: string;
      badge?: string;
      meta?: Record<string, unknown>;
    }
  ) =>
    requestJson<{ items: PluginRecentPlaceDto[] }>(
      `/api/plugins/${encodeURIComponent(pluginId)}/recents`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  deletePluginRecent: (pluginId: string, fieldKey: string, value: string) => {
    const params = new URLSearchParams({ fieldKey, value });
    return requestJson<{ ok: boolean; deleted: number; items: PluginRecentPlaceDto[] }>(
      `/api/plugins/${encodeURIComponent(pluginId)}/recents?${params.toString()}`,
      { method: 'DELETE' }
    );
  },
  clearPluginRecents: (pluginId: string, fieldKey: string) => {
    const params = new URLSearchParams({ fieldKey, all: '1' });
    return requestJson<{ ok: boolean; deleted: number; items: PluginRecentPlaceDto[] }>(
      `/api/plugins/${encodeURIComponent(pluginId)}/recents?${params.toString()}`,
      { method: 'DELETE' }
    );
  },
  savePluginMock: (
    pluginId: string,
    payload: {
      label: string;
      captureId?: string;
      config?: Record<string, unknown>;
      overwriteId?: string;
    }
  ) =>
    requestJson<{ scenario: MockScenarioMeta; plugin: PluginMeta }>(
      `/api/plugins/${encodeURIComponent(pluginId)}/mocks`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  deletePluginMock: (pluginId: string, scenarioId: string) =>
    requestJson<{ ok: boolean; plugin: PluginMeta }>(
      `/api/plugins/${encodeURIComponent(pluginId)}/mocks/${encodeURIComponent(scenarioId)}`,
      { method: 'DELETE' }
    ),

  getLayouts: () => requestJson<{ layouts: LayoutDto[] }>('/api/layouts'),
  createLayout: (payload: {
    name: string;
    canvas?: Partial<LayoutCanvasSpec>;
    style?: Partial<LayoutStyle>;
    tree: LayoutNode;
    displayOverride?: Partial<LayoutDisplayOverride>;
  }) => requestJson<{ layout: LayoutDto }>('/api/layouts', { method: 'POST', body: JSON.stringify(payload) }),
  updateLayout: (
    id: string,
    payload: {
      name?: string;
      canvas?: Partial<LayoutCanvasSpec>;
      style?: Partial<LayoutStyle>;
      tree?: LayoutNode;
      displayOverride?: Partial<LayoutDisplayOverride>;
    }
  ) =>
    requestJson<{ layout: LayoutDto }>(`/api/layouts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteLayout: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/layouts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  ensureLayoutPreview: (id: string) =>
    requestJson<{ layout: LayoutDto; preview: LayoutDisplayedContentDto; generated: boolean }>(
      `/api/layouts/${encodeURIComponent(id)}/ensure-preview`,
      { method: 'POST' }
    ),
  getLayoutVersions: (id: string) =>
    requestJson<{ versions: LayoutVersionDto[] }>(`/api/layouts/${encodeURIComponent(id)}/versions`),
  restoreLayoutVersion: (id: string, version: number) =>
    requestJson<{ layout: LayoutDto }>(
      `/api/layouts/${encodeURIComponent(id)}/versions/${version}/restore`,
      { method: 'POST' }
    ),
  getLayoutHistory: (id: string, opts?: { version?: number; limit?: number }) => {
    const params = new URLSearchParams();
    if (opts?.version !== undefined) params.set('version', String(opts.version));
    if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return requestJson<{ items: LayoutDisplayedContentDto[]; versions: LayoutVersionDto[] }>(
      `/api/layouts/${encodeURIComponent(id)}/history${qs ? `?${qs}` : ''}`
    );
  },
  runLayout: (id: string, force = false) =>
    requestJson<{ status: string; summary: string | null; details: RunDisplayDetailDto[] }>(
      `/api/layouts/${encodeURIComponent(id)}/run`,
      { method: 'POST', body: JSON.stringify({ force }) }
    ),
  previewLayout: (req: LayoutPreviewRequest) =>
    requestJson<LayoutPreviewResponse>('/api/layouts/preview', {
      method: 'POST',
      body: JSON.stringify(req),
    }),
  pushLayoutPreviewToTag: (payload: {
    mac: string;
    layoutId?: string;
    canvas?: Partial<LayoutCanvasSpec>;
    tree: LayoutNode;
    style?: Partial<LayoutStyle>;
    useMock?: boolean;
    scenarioMap?: Record<string, string>;
    colorMode?: ColorOverride;
    rotate?: Rotation;
    dither?: DitherMode;
    invert?: boolean;
    lut?: number;
  }) =>
    requestJson<{
      ok: boolean;
      mac: string;
      apId: string;
      apName: string;
      payloadHash: string;
      payloadBytes: number;
      formatLabel: string;
    }>('/api/layouts/push-preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getTriggers: () => requestJson<{ triggers: TriggerDto[] }>('/api/triggers'),
  createTrigger: (payload: {
    id?: string;
    name: string;
    description?: string;
    priority?: number;
    maxActiveSec?: number;
    haRule?: TriggerHaRule | null;
  }) =>
    requestJson<{ trigger: TriggerDto }>('/api/triggers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateTrigger: (
    id: string,
    payload: {
      name?: string;
      description?: string;
      priority?: number;
      maxActiveSec?: number;
      haRule?: TriggerHaRule | null;
    }
  ) =>
    requestJson<{ trigger: TriggerDto }>(`/api/triggers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteTrigger: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/triggers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  fireTrigger: (
    id: string,
    payload?: {
      source?: TriggerSource;
      reason?: string;
      maxActiveSec?: number | null;
      force?: boolean;
    }
  ) =>
    requestJson<{
      ok: boolean;
      active: boolean;
      trigger: TriggerDto;
      runResult: { status: string; summary: string | null; details: RunDisplayDetailDto[] };
    }>(`/api/triggers/${encodeURIComponent(id)}/trigger`, {
      method: 'POST',
      body: JSON.stringify(payload ?? { source: 'manual' }),
    }),
  clearTrigger: (id: string) =>
    requestJson<{
      ok: boolean;
      active: boolean;
      cleared: boolean;
      trigger: TriggerDto;
      restoredTags: RunDisplayDetailDto[];
    }>(`/api/triggers/${encodeURIComponent(id)}/trigger`, { method: 'DELETE' }),

  getHaStatus: () => requestJson<{ status: HaStatusDto }>('/api/ha/status'),
  testHa: (payload: { baseUrl?: string; accessToken?: string }) =>
    requestJson<HaTestResultDto>('/api/ha/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getHaEntities: (q?: string, domain?: string, limit = 40) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (domain) params.set('domain', domain);
    params.set('limit', String(limit));
    return requestJson<{ connected: boolean; entities: HaEntitySummaryDto[] }>(
      `/api/ha/entities?${params.toString()}`
    );
  },
  reconnectHa: () =>
    requestJson<{ status: HaStatusDto }>('/api/ha/reconnect', { method: 'POST' }),
  previewSchedule: (schedule: ScheduleConfig) =>
    requestJson<{ nextRuns: string[] }>('/api/layouts/schedule-preview', {
      method: 'POST',
      body: JSON.stringify({ schedule }),
    }),

  getAps: () => requestJson<{ aps: ApStatusDto[] }>('/api/aps'),
  testAp: (baseUrl: string) =>
    requestJson<ApTestResultDto>('/api/aps/test', {
      method: 'POST',
      body: JSON.stringify({ baseUrl }),
    }),
  createAp: (payload: {
    name: string;
    baseUrl: string;
    uiUrl?: string;
    enabled?: boolean;
    sortOrder?: number;
  }) =>
    requestJson<{ ap: ApStatusDto; aps: ApStatusDto[] }>('/api/aps', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateAp: (
    id: string,
    payload: {
      name?: string;
      baseUrl?: string;
      uiUrl?: string;
      enabled?: boolean;
      sortOrder?: number;
    }
  ) =>
    requestJson<{ ap: ApStatusDto; aps: ApStatusDto[] }>(`/api/aps/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteAp: (id: string) =>
    requestJson<{ ok: boolean; aps: ApStatusDto[] }>(`/api/aps/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  syncAp: (id: string) =>
    requestJson<{ ap: ApStatusDto; aps: ApStatusDto[]; tags: TagWithBindingDto[]; apStatus: ApStatusDto }>(
      `/api/aps/${encodeURIComponent(id)}/sync`,
      { method: 'POST' }
    ),

  getTags: (apId?: string) =>
    requestJson<{ tags: TagWithBindingDto[]; aps: ApStatusDto[]; apStatus: ApStatusDto }>(
      apId ? `/api/tags?apId=${encodeURIComponent(apId)}` : '/api/tags'
    ),
  syncTags: (apId?: string) =>
    requestJson<{ tags: TagWithBindingDto[]; aps: ApStatusDto[]; apStatus: ApStatusDto }>('/api/tags/sync', {
      method: 'POST',
      body: JSON.stringify(apId ? { apId } : {}),
    }),
  updateBinding: (
    mac: string,
    patch: {
      layoutId?: string | null;
      enabled?: boolean;
      schedule?: ScheduleConfig;
      triggerBindings?: TagTriggerBindingDto[];
      colorMode?: ColorOverride;
      rotate?: Rotation;
      lut?: number;
      dither?: DitherMode;
      invert?: boolean;
      checkinIntervalSec?: number;
      selectiveMode?: SelectiveRefreshMode;
      selectiveFullInterval?: number;
      livePushEnabled?: boolean;
      livePushCooldownSec?: number;
      pinnedApId?: string | null;
    }
  ) =>
    requestJson<{ binding: DisplayBindingDto; tag?: TagWithBindingDto }>(
      `/api/tags/${encodeURIComponent(mac)}/binding`,
      { method: 'PUT', body: JSON.stringify(patch) }
    ),
  pushTag: (mac: string, opts: boolean | { force?: boolean; mode?: DisplayPushMode } = true) =>
    requestJson<{ detail: RunDisplayDetailDto }>(`/api/tags/${encodeURIComponent(mac)}/push`, {
      method: 'POST',
      body: JSON.stringify(typeof opts === 'boolean' ? { force: opts } : opts),
    }),
  pushTagBlob: (mac: string, payloadHash: string, mode: 'full' | 'selective' = 'full') =>
    requestJson<{ detail: RunDisplayDetailDto }>(`/api/tags/${encodeURIComponent(mac)}/push-blob`, {
      method: 'POST',
      body: JSON.stringify({ payloadHash, mode }),
    }),
  getTagHistory: (mac: string, limit = 50) =>
    requestJson<{ items: ImageHistoryItemDto[] }>(`/api/tags/${encodeURIComponent(mac)}/history?limit=${limit}`),

  renderTilePreview: (req: TilePreviewRequest) =>
    requestJson<TilePreviewResponse>('/api/preview/tile', { method: 'POST', body: JSON.stringify(req) }),

  getRuns: (limit = 60, layoutId?: string) =>
    requestJson<{ runs: RunHistoryDto[] }>(
      `/api/runs?limit=${limit}${layoutId ? `&layoutId=${encodeURIComponent(layoutId)}` : ''}`
    ),
  getSettings: () => requestJson<{ settings: AppSettingsDto }>('/api/settings'),
  updateSettings: (patch: Partial<AppSettingsDto>) =>
    requestJson<{ settings: AppSettingsDto }>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }),

  uploadImage: async (file: File): Promise<UploadedImageDto> => {
    const DIRECT_TYPES = new Set(['image/png', 'image/gif', 'image/svg+xml']);
    let bodyBlob: Blob = file;
    let contentType = file.type;

    if (!DIRECT_TYPES.has(file.type) || file.size > 8 * 1024 * 1024) {
      const bitmap = await createImageBitmap(file);
      try {
        const maxDim = 1600;
        const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D context unavailable');
        ctx.drawImage(bitmap, 0, 0, w, h);

        let converted = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!converted) throw new Error('Failed to encode image as PNG');
        if (converted.size > 8 * 1024 * 1024) {
          const jpgBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.95));
          if (jpgBlob) {
            converted = jpgBlob;
            contentType = 'image/jpeg';
          } else {
            contentType = 'image/png';
          }
        } else {
          contentType = 'image/png';
        }
        bodyBlob = converted;
      } finally {
        bitmap.close();
      }
    }

    const res = await fetch(withApiBase('/api/uploads/image'), {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        'X-File-Name': encodeURIComponent(file.name),
      },
      body: bodyBlob,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `Upload failed: HTTP ${res.status}`);
    }
    return data as UploadedImageDto;
  },
};
