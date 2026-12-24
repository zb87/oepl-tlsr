export type ColorVariant = 'bw' | 'bwr';
export type ColorOverride = 'inherit' | 'bwr' | 'bw';
export type LayoutColorModeOverride = ColorOverride;
export type LayoutLutOverride = number;
export type SelectiveRefreshMode = 'auto' | 'full_only';
export type DisplayPushMode = 'full' | 'auto' | 'selective';
export type Rotation = 0 | 1 | 2 | 3;

export interface RenderingSettings {
  colorMode: ColorOverride;
  rotate: Rotation;
  lut: number;
  dither: DitherMode;
  invert: boolean;
  checkinIntervalSec: number;
}

export interface LayoutDisplayOverride {
  colorMode: LayoutColorModeOverride;
  lut: LayoutLutOverride;
}

export type DitherMode = 0 | 1 | 2;
export type ImageFitMode = 'contain' | 'cover' | 'stretch';
export type ImageBgColor = 'white' | 'black';

export type SplitDirection = 'row' | 'column';
export type DividerStyle = 'solid' | 'dashed' | 'none';
export type SplitDividerOverride = 'inherit' | DividerStyle;
export type DividerColor = 'black' | 'red';
export type TileBgColor = 'white' | 'black' | 'red';

export interface TilePadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type FontColorOption = 'auto' | 'black' | 'red' | 'white';
export type TextAlignOption = 'left' | 'center' | 'right';
export type TextVerticalAlignOption = 'top' | 'center' | 'bottom';
export type TextWidthMode = 'auto' | 'fixed';
export type TextOverflowMode = 'truncate' | 'squeeze' | 'shrink';
export type IconSizeValue = 'auto' | number;

export interface FontConfig {
  size: 'auto' | number;
  color: FontColorOption;
  bold: boolean;
  align: TextAlignOption;
  verticalAlign?: TextVerticalAlignOption;
  lineHeight?: 'auto' | number;
  widthMode: TextWidthMode;
  fixedWidth?: number;
  overflow?: TextOverflowMode;
}

export interface TextHitBox {
  tileId?: string;
  fieldKey: string;
  label: string;
  kind?: 'text' | 'icon';
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TileBoxStyle {
  padding?: Partial<TilePadding>;
  background?: TileBgColor;
}

export interface LayoutStyle {
  dividerStyle: DividerStyle;
}

export interface LayoutCanvasSpec {
  presetId?: string;
  width: number;
  height: number;
  colorMode: ColorVariant;
}

export interface TileNode {
  id: string;
  kind: 'tile';
  pluginId: string | null;
  tileType: string | null;
  config: Record<string, unknown>;
  style?: TileBoxStyle;
}

export interface SplitNode {
  id: string;
  kind: 'split';
  direction: SplitDirection;
  ratio: number;
  gap?: number;
  dividerStyle?: SplitDividerOverride;
  dividerThickness?: 1 | 2;
  dividerColor?: DividerColor;
  first: LayoutNode;
  second: LayoutNode;
}

export type LayoutNode = TileNode | SplitNode;

export interface ComputedTileRect {
  nodeId: string;
  node: TileNode;
  x: number;
  y: number;
  width: number;
  height: number;
  innerX: number;
  innerY: number;
  innerWidth: number;
  innerHeight: number;
  padding: TilePadding;
  background: TileBgColor;
}

export interface ComputedDividerLine {
  splitId: string;
  direction: SplitDirection;
  style: DividerStyle;
  thickness: 1 | 2;
  color: DividerColor;
  gap: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  handleX: number;
  handleY: number;
  handleW: number;
  handleH: number;
  boundsX: number;
  boundsY: number;
  boundsW: number;
  boundsH: number;
}

export interface UploadedImageDto {
  imageId: string;
  mimeType: string;
  fileName: string;
  bytes: number;
  url: string;
}

export type TriggerHaOperator = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'in';

export interface TriggerHaCondition {
  entityId: string;
  attribute?: string;
  operator: TriggerHaOperator;
  value: string;
}

export interface TriggerHaRule {
  enabled: boolean;
  match: 'all' | 'any';
  conditions: TriggerHaCondition[];
  forSeconds?: number;
  clearForSeconds?: number;
}

export interface HaEntitySummaryDto {
  entityId: string;
  domain: string;
  friendlyName: string;
  state: string;
  unitOfMeasurement?: string;
  deviceClass?: string;
  lastChanged?: string;
}

export interface HaStatusDto {
  configured: boolean;
  connected: boolean;
  connecting: boolean;
  url: string;
  haVersion: string | null;
  entityCount: number;
  lastEventAt: string | null;
  lastError: string | null;
}

export interface HaTestResultDto {
  ok: boolean;
  haVersion?: string;
  entityCount?: number;
  message?: string;
  error?: string;
}

export interface HaSensorListRow {
  entityId: string;
  label?: string;
  unit?: string;
  decimals?: 'auto' | '0' | '1' | '2';
  highThreshold?: string;
  lowThreshold?: string;
  livePushThreshold?: string;
}

export interface PluginLookupItem {
  value: string;
  label: string;
  subtitle?: string;
  badge?: string;
  meta?: Record<string, unknown>;
}

export interface PluginLookupResponse {
  items: PluginLookupItem[];
  notice?: string;
}

export interface PluginRecentPlaceDto extends PluginLookupItem {
  pluginId: string;
  fieldKey: string;
  usedAt: string;
}

export interface ConfigFieldLookupSpec {
  searchPlaceholder?: string;
  /** Minimum characters to trigger remote lookup (0 = fetch immediately on focus, e.g. HA). Default: 1. */
  minQueryLength?: number;
  /** Optional sibling tile config key to auto-fill with item.label when empty (e.g. 'locationLabel'). */
  autoFillFieldKey?: string;
  /** Human-readable noun for UI labels ('place', 'station', 'entity'). */
  entityLabel?: string;
  /** Keys from the same form forwarded as lookup context (e.g. ['apiKey', 'apiUrl']). */
  contextKeys?: string[];
  /** Static extra params passed to plugin lookup (e.g. { domains: ['sensor'] }). */
  params?: Record<string, unknown>;
  /** Whether to record & show MRU recent items for this field (default: true). */
  recordRecents?: boolean;
  /** Max lookup results to request (default: 12). */
  limit?: number;
  /** Whether blur commits arbitrary free-form manual input (e.g. HA entity_id) vs strict ID pattern. */
  allowAnyManualInput?: boolean;
}

export interface ConfigFieldVisibilityRule {
  key: string;
  values: Array<string | number | boolean>;
}

export type ConfigField = (
  | {
      key: string;
      label: string;
      type: 'string';
      default: string;
      placeholder?: string;
      help?: string;
      required?: boolean;
      secret?: boolean;
      lookup?: ConfigFieldLookupSpec;
    }
  | {
      key: string;
      label: string;
      type: 'date';
      default: string;
      help?: string;
      required?: boolean;
    }
  | {
      key: string;
      label: string;
      type: 'number';
      default: number;
      min?: number;
      max?: number;
      step?: number;
      help?: string;
    }
  | {
      key: string;
      label: string;
      type: 'boolean';
      default: boolean;
      help?: string;
    }
  | {
      key: string;
      label: string;
      type: 'select';
      default: string;
      options: { value: string; label: string }[];
      help?: string;
    }
  | {
      key: string;
      label: string;
      type: 'image';
      default: string;
      help?: string;
      required?: boolean;
    }
  | {
      key: string;
      label: string;
      type: 'font';
      default: FontConfig;
      help?: string;
    }
  | {
      key: string;
      label: string;
      type: 'iconSize';
      default: IconSizeValue;
      optimizedSizes: number[];
      presetSizes?: number[];
      min?: number;
      max?: number;
      help?: string;
    }
  | {
      key: string;
      label: string;
      type: 'haEntityList';
      default: HaSensorListRow[];
      maxItems?: number;
      help?: string;
    }
) & {
  visibleWhen?: ConfigFieldVisibilityRule;
};

export type ScheduleConfig =
  | {
      mode: 'daily_times';
      times: string[]; // HH:MM strings, e.g. ['00:05', '06:05', '12:05', '18:05']
      timezone?: string;
    }
  | {
      mode: 'interval';
      everyMinutes: number;
      activeFrom?: string; // HH:MM
      activeTo?: string; // HH:MM
      timezone?: string;
    }
  | {
      mode: 'cron';
      expression: string;
      timezone?: string;
    };

export interface MockScenarioMeta {
  id: string;
  label: string;
  isCustom?: boolean;
  updatedAt?: string;
}

export type TriggerSource = 'api' | 'plugin' | 'manual' | 'ha';
export type TriggerScheduleMode = 'inherit' | 'none' | 'custom';

export interface TriggerDto {
  id: string;
  name: string;
  description: string;
  priority: number;
  maxActiveSec: number;
  haRule: TriggerHaRule | null;
  haRuleMatched?: boolean | null;
  active: boolean;
  source: TriggerSource;
  reason: string | null;
  activatedAt: string | null;
  expiresAt: string | null;
  subscribedTagCount: number;
  subscribedTagMacs: string[];
  createdAt: string;
  updatedAt: string;
}

export interface TagTriggerBindingDto {
  triggerId: string;
  layoutId: string | null;            // null = inherit
  scheduleMode: TriggerScheduleMode;  // 'inherit' | 'none' | 'custom'
  schedule: ScheduleConfig | null;    // used when scheduleMode === 'custom'
  colorMode: ColorOverride;           // 'inherit' | 'bwr' | 'bw'
  rotate: Rotation | null;            // null = inherit
  lut: number | null;                 // null = inherit
  dither: DitherMode | null;          // null = inherit
  invert: boolean | null;             // null = inherit
  checkinIntervalSec: number | null;  // null or -1 = inherit; 0 = AP default; 5..86400 = custom
  livePushEnabled: boolean | null;    // null = inherit
  livePushCooldownSec: number | null; // null = inherit
}

export interface TagActiveTriggerSummary {
  id: string;
  name: string;
  source: TriggerSource;
  reason: string | null;
  priority: number;
  activatedAt: string;
  expiresAt: string | null;
  overridesSummary: string[];
}

export interface TagEffectiveConfigDto {
  layoutId: string | null;
  layoutName: string | null;
  schedule: ScheduleConfig | null;
  colorMode: ColorOverride;
  rotate: Rotation;
  lut: number;
  dither: DitherMode;
  invert: boolean;
  checkinIntervalSec: number;
  livePushEnabled: boolean;
  livePushCooldownSec: number;
  layoutOwnerTriggerId: string | null;
}

export interface PluginTileMeta {
  id: string;
  name: string;
  description: string;
  configSchema: ConfigField[];
  recommendedDither?: DitherMode;
  defaultMinWidth?: number;
  defaultMinHeight?: number;
}

export interface PluginMeta {
  id: string;
  name: string;
  version: string;
  description: string;
  globalConfigSchema: ConfigField[];
  globalConfig: Record<string, unknown>;
  dataConfigSchema: ConfigField[];
  tiles: PluginTileMeta[];
  mockScenarios: MockScenarioMeta[];
  allowCustomMocks?: boolean;
  recentPlaces?: Record<string, PluginRecentPlaceDto[]>;
}

export interface LayoutLatestPreviewDto {
  historyId: number;
  layoutVersion: number;
  payloadHash: string;
  pngUrl: string;
  isMock: boolean;
  trigger: string;
  mac: string | null;
  tagAlias: string | null;
  displayedAt: string;
}

export interface LayoutVersionDto {
  layoutId: string;
  version: number;
  name: string;
  canvas: LayoutCanvasSpec;
  style: LayoutStyle;
  tree: LayoutNode;
  displayOverride: LayoutDisplayOverride;
  restoredFromVersion: number | null;
  displayedCount: number;
  latestPreviewUrl: string | null;
  createdAt: string;
}

export interface LayoutDisplayedContentDto {
  id: number;
  layoutId: string;
  layoutVersion: number;
  mac: string | null;
  tagAlias: string | null;
  apId: string | null;
  apName: string | null;
  payloadHash: string;
  contentHash: string;
  trigger: string;
  isMock: boolean;
  summary: string | null;
  displayedAt: string;
  blob: ImageBlobMetaDto;
}

export interface LayoutDto {
  id: string;
  name: string;
  version: number;
  versionCount: number;
  canvas: LayoutCanvasSpec;
  style: LayoutStyle;
  tree: LayoutNode;
  displayOverride: LayoutDisplayOverride;
  boundCount: number;
  triggerRefCount: number;
  tileCount: number;
  tileSummary: string[];
  latestPreview: LayoutLatestPreviewDto | null;
  displayedContentCount: number;
  currentVersionDisplayedCount: number;
  lastRunAt: string | null;
  lastContentHash: string | null;
  lastSummary: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AccessPointDto {
  id: string;
  name: string;
  baseUrl: string;
  uiUrl: string;
  enabled: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface TagApObservationDto {
  apId: string;
  apName: string;
  apOnline: boolean;
  rssi: number;
  lqi: number;
  lastSeen: number;
  estimatedLastSeenAt: string | null;
  pending: number;
  apHash: string;
  syncedAt: string;
}

export interface DisplayBindingDto {
  mac: string;
  layoutId: string | null;
  enabled: boolean;
  schedule: ScheduleConfig;
  triggerBindings: TagTriggerBindingDto[];
  colorMode: ColorOverride;
  rotate: Rotation;
  lut: number;
  dither: DitherMode;
  invert: boolean;
  checkinIntervalSec: number;
  selectiveMode: SelectiveRefreshMode;
  selectiveFullInterval: number;
  livePushEnabled: boolean;
  livePushCooldownSec: number;
  pinnedApId: string | null;
  lastPushedApId: string | null;
  lastPushedContentHash: string | null;
  lastPushedBitmapHash: string | null;
  lastPushedAt: string | null;
  lastPushBytes: number | null;
  lastPushFormat: string | null;
  lastPushError: string | null;
  updatedAt: string;
}

export type PreviewStatus = 'synced' | 'pushed' | 'bound_pending' | 'unbound';

export interface TagWithBindingDto {
  mac: string;
  alias: string;
  hwType: number;
  typeName: string;
  width: number;
  height: number;
  hwColor: string;
  bpp: number;
  bufRot: number;
  capabilities: number;
  apRotate: number;
  apLut: number;
  apInvert: boolean;
  pullIntervalSec: number;
  effectivePullSec: number;
  batteryMv: number;
  rssi: number;
  lqi: number;
  temperature: number;
  apHash: string;
  pending: number;
  lastSeen: number;
  syncedAt: string;
  binding: DisplayBindingDto;
  boundLayoutName: string | null;
  nextRuns: string[];
  activeTriggers: TagActiveTriggerSummary[];
  effectiveConfig: TagEffectiveConfigDto;
  activeApId: string | null;
  activeApName: string | null;
  apRouteMode: 'pinned' | 'auto' | 'unassigned';
  apObservations: TagApObservationDto[];
  previewStatus: PreviewStatus;
  currentPreviewUrl: string | null;
  historyCount: number;
}

export interface ImageBlobMetaDto {
  payloadHash: string;
  datatype: number;
  formatLabel: string;
  payloadBytes: number;
  rawBytes: number;
  width: number;
  height: number;
  colorMode: ColorVariant;
  rotate: Rotation;
  dither: DitherMode;
  invert: boolean;
  sourceLabel: string;
  contentHash: string;
  createdAt: string;
  pngUrl: string;
  binUrl: string;
}

export interface ImageHistoryItemDto {
  id: number;
  mac: string;
  layoutId: string | null;
  sourceLabel: string;
  apId?: string | null;
  apName?: string | null;
  payloadHash: string;
  contentHash: string;
  trigger: string;
  lut: number;
  pushedAt: string;
  blob: ImageBlobMetaDto;
}

export interface RunDisplayDetailDto {
  mac: string;
  alias: string;
  action: 'pushed' | 'skipped' | 'error';
  apId?: string | null;
  apName?: string | null;
  reason?: string;
  payloadHash?: string;
  payloadBytes?: number;
  formatLabel?: string;
  error?: string;
}

export interface RunHistoryDto {
  id: number;
  layoutId: string;
  layoutName?: string;
  trigger: string;
  startedAt: string;
  finishedAt: string | null;
  status: 'ok' | 'unchanged' | 'partial' | 'error';
  contentHash: string | null;
  summary: string | null;
  displaysEvaluated: number;
  displaysPushed: number;
  displaysSkipped: number;
  details: RunDisplayDetailDto[];
}

export interface ApStatusDto {
  id: string;
  name: string;
  enabled: boolean;
  sortOrder: number;
  online: boolean;
  alias: string;
  hw: string;
  channel: number;
  tags: number;
  activeTags: number;
  pending: number;
  epoch?: number;
  psramFreeKb?: number;
  spiffsFreeKb?: number;
  apUrl: string;
  apUiUrl: string;
  lastSyncAt: string | null;
  error?: string;
}

export interface ApTestResultDto {
  ok: boolean;
  stats?: {
    alias: string;
    hw: string;
    online: boolean;
    channel: number;
    tags: number;
    pending: number;
    epoch?: number;
  };
  error?: string;
}

export interface AppSettingsDto {
  oeplApUrl: string;
  apUiUrl: string;
  timezone: string;
  tagSyncIntervalSec: number;
}

export interface TilePreviewRequest {
  pluginId: string;
  tileType: string;
  config?: Record<string, unknown>;
  scenarioId?: string;
  width: number;
  height: number;
  colorMode: ColorVariant;
  dither?: DitherMode;
  invert?: boolean;
  background?: TileBgColor;
  padding?: Partial<TilePadding>;
}

export interface TilePreviewResponse {
  pluginId: string;
  tileType: string;
  scenarioId: string;
  width: number;
  height: number;
  colorMode: ColorVariant;
  dither: DitherMode;
  datatype: number;
  formatLabel: string;
  payloadBytes: number;
  rawBytes: number;
  savedPct: number;
  payloadHash: string;
  contentHash: string;
  summary?: string;
  renderedAt: string;
  pngDataUrl: string;
  textHitBoxes: TextHitBox[];
  liveCaptureId?: string;
}

export interface TileRenderStatusDto {
  status: 'ok' | 'cached' | 'error' | 'empty';
  error?: string;
  summary?: string;
}

export interface LayoutPreviewRequest {
  layoutId?: string;
  tree: LayoutNode;
  style?: Partial<LayoutStyle>;
  canvas: Partial<LayoutCanvasSpec>;
  useMock?: boolean;
  scenarioMap?: Record<string, string>;
  dither?: DitherMode;
  invert?: boolean;
}

export interface LayoutPreviewResponse {
  width: number;
  height: number;
  colorMode: ColorVariant;
  datatype: number;
  formatLabel: string;
  payloadBytes: number;
  rawBytes: number;
  savedPct: number;
  payloadHash: string;
  contentHash: string;
  summary?: string;
  warnings: string[];
  renderedAt: string;
  pngDataUrl: string;
  tileRects: ComputedTileRect[];
  dividers: ComputedDividerLine[];
  tileStatuses: Record<string, TileRenderStatusDto>;
  textHitBoxes: TextHitBox[];
}
