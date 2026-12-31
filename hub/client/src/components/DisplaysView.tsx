import { useEffect, useId, useRef, useState } from 'react';
import { Battery, History, Pencil, Pin, Plus, Radio, RefreshCw, Sliders, Trash2, Wifi, XCircle, Zap } from 'lucide-react';
import type {
  ApStatusDto,
  ColorOverride,
  DisplayPushMode,
  DitherMode,
  ImageHistoryItemDto,
  LayoutDto,
  RenderingSettings,
  Rotation,
  ScheduleConfig,
  SelectiveRefreshMode,
  TagTriggerBindingDto,
  TagWithBindingDto,
  TriggerDto,
  TriggerScheduleMode,
} from '../../../shared/types';
import { api, withApiBase } from '../api';
import { formatLabelBadgeClass, formatPayloadSize } from '../utils/pushFormat';
import { CAP_SUPPORTS_SELECTIVE, PushSplitButton } from './PushSplitButton';
import { ScheduleEditor } from './ScheduleEditor';

interface DisplaysViewProps {
  tags: TagWithBindingDto[];
  aps: ApStatusDto[];
  layouts: LayoutDto[];
  triggers: TriggerDto[];
  syncing: boolean;
  onSync: () => void;
  onRefresh: () => void;
  onEditLayout: (layoutId: string) => void;
  notify: (msg: string, isError?: boolean) => void;
}

const DEFAULT_TAG_SCHEDULE: ScheduleConfig = {
  mode: 'daily_times',
  times: ['00:05', '06:05', '12:05', '18:05'],
  timezone: 'Europe/Zurich',
};

const DEFAULT_TRIGGER_REFRESH_SCHEDULE: ScheduleConfig = {
  mode: 'interval',
  everyMinutes: 5,
  timezone: 'Europe/Zurich',
};

function summarizeSchedule(s: ScheduleConfig): string {
  if (s.mode === 'daily_times') {
    return `Daily @ ${s.times.join(', ')}`;
  }
  if (s.mode === 'interval') {
    const win = s.activeFrom && s.activeTo ? ` · ${s.activeFrom}–${s.activeTo}` : '';
    return `Every ${s.everyMinutes}m${win}`;
  }
  return `Cron: ${s.expression}`;
}

function formatColorModeLabel(mode: ColorOverride): string {
  if (mode === 'inherit') return 'Inherit Layout';
  if (mode === 'bw') return 'BW Only';
  return 'BWR';
}

function isTagBwOnly(tag: TagWithBindingDto | null): boolean {
  if (!tag) return false;
  return tag.bpp <= 1 || tag.hwColor === 'BW';
}

interface RenderingSettingsFieldsProps {
  idPrefix: string;
  value: RenderingSettings;
  bwOnlyTag: boolean;
  onChange: (next: RenderingSettings) => void;
}

function RenderingSettingsFields({
  idPrefix,
  value,
  bwOnlyTag,
  onChange,
}: RenderingSettingsFieldsProps) {
  const effectiveColorValue: ColorOverride =
    bwOnlyTag && value.colorMode === 'bwr' ? 'inherit' : value.colorMode;

  return (
    <>
      <div className="field-row">
        <div className="field">
          <label htmlFor={`${idPrefix}-cm`}>Color Mode</label>
          <select
            id={`${idPrefix}-cm`}
            value={effectiveColorValue}
            onChange={(e) => onChange({ ...value, colorMode: e.target.value as ColorOverride })}
          >
            <option value="inherit">Inherit Layout</option>
            {!bwOnlyTag && <option value="bwr">BWR (Black / White / Red)</option>}
            <option value="bw">BW Only (Fast 1-bpp)</option>
          </select>
          {bwOnlyTag && (
            <span className="hint">BW-only tag: Inherit Layout renders as BW Only.</span>
          )}
        </div>

        <div className="field">
          <label htmlFor={`${idPrefix}-rot`}>Orientation / Rotation</label>
          <select
            id={`${idPrefix}-rot`}
            value={value.rotate}
            onChange={(e) => onChange({ ...value, rotate: Number(e.target.value) as Rotation })}
          >
            <option value={0}>0° (Landscape)</option>
            <option value={1}>90° (Portrait)</option>
            <option value={2}>180° (Inverted Landscape)</option>
            <option value={3}>270° (Portrait Flipped)</option>
          </select>
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor={`${idPrefix}-lut`}>Refresh LUT</label>
          <select
            id={`${idPrefix}-lut`}
            value={String(value.lut)}
            onChange={(e) => onChange({ ...value, lut: Number(e.target.value) })}
          >
            <option value="0">0 — Default Full Refresh</option>
            <option value="1">1 — No Repeats</option>
            <option value="2">2 — Fast No-Reds (BW)</option>
            <option value="3">3 — Fast</option>
            <option value="4">4 — Fast BWR</option>
          </select>
        </div>

        <div className="field">
          <label htmlFor={`${idPrefix}-dith`}>Dither</label>
          <select
            id={`${idPrefix}-dith`}
            value={value.dither}
            onChange={(e) => onChange({ ...value, dither: Number(e.target.value) as DitherMode })}
          >
            <option value={0}>Nearest (Crispest for Text &amp; Charts)</option>
            <option value={1}>Error Diffusion (Floyd-Steinberg)</option>
            <option value={2}>Ordered Pattern</option>
          </select>
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor={`${idPrefix}-ci`}>Check-in Interval (s)</label>
          <input
            id={`${idPrefix}-ci`}
            type="number"
            min={-1}
            max={86400}
            step={1}
            value={value.checkinIntervalSec}
            onChange={(e) => {
              const raw = e.target.value;
              const n = raw === '' ? -1 : Math.round(Number(raw));
              onChange({
                ...value,
                checkinIntervalSec: Number.isFinite(n) ? Math.max(-1, Math.min(86400, n)) : -1,
              });
            }}
          />
          <span className="hint">
            -1 = no change, 0 = AP default, 5–86400 = custom seconds.
          </span>
        </div>

        <div className="checkbox-row" style={{ alignSelf: 'end', paddingBottom: '0.5rem' }}>
          <input
            id={`${idPrefix}-inv`}
            type="checkbox"
            checked={value.invert}
            onChange={(e) => onChange({ ...value, invert: e.target.checked })}
          />
          <label htmlFor={`${idPrefix}-inv`}>Invert Black/White polarity</label>
        </div>
      </div>
    </>
  );
}

type SizeFilter = 'all' | 'bound' | 'unbound' | '750' | '420' | '266';

function previewStatusBadge(status: TagWithBindingDto['previewStatus']) {
  switch (status) {
    case 'synced':
      return <span className="badge ok">On Screen</span>;
    case 'pushed':
      return <span className="badge accent">Queued / Pushed</span>;
    case 'bound_pending':
      return <span className="badge warn">Preview (Not Pushed Yet)</span>;
    default:
      return <span className="badge">Unbound</span>;
  }
}

export function DisplaysView({
  tags,
  aps,
  layouts,
  triggers,
  syncing,
  onSync,
  onRefresh,
  onEditLayout,
  notify,
}: DisplaysViewProps) {
  const uid = useId();
  const [filter, setFilter] = useState<SizeFilter>('all');
  const [apFilter, setApFilter] = useState<string>('all');
  const [busyMac, setBusyMac] = useState<string | null>(null);
  const [busyHistoryHash, setBusyHistoryHash] = useState<string | null>(null);

  const settingsDialogRef = useRef<HTMLDialogElement>(null);
  const [editingTag, setEditingTag] = useState<TagWithBindingDto | null>(null);
  const [formState, setFormState] = useState<{
    layoutId: string;
    pinnedApId: string;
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
  }>({
    layoutId: '',
    pinnedApId: '',
    enabled: true,
    schedule: DEFAULT_TAG_SCHEDULE,
    triggerBindings: [],
    colorMode: 'inherit',
    rotate: 0,
    lut: 1,
    dither: 0,
    invert: false,
    checkinIntervalSec: -1,
    selectiveMode: 'auto',
    selectiveFullInterval: 10,
    livePushEnabled: false,
    livePushCooldownSec: 60,
  });

  const historyDialogRef = useRef<HTMLDialogElement>(null);
  const [historyTag, setHistoryTag] = useState<TagWithBindingDto | null>(null);
  const [historyItems, setHistoryItems] = useState<ImageHistoryItemDto[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const boundTags = tags.filter((t) => Boolean(t.binding.layoutId || t.effectiveConfig.layoutId || t.activeTriggers.length > 0));

  const filteredTags = tags.filter((t) => {
    if (apFilter !== 'all' && t.activeApId !== apFilter) return false;
    if (filter === 'bound') return Boolean(t.binding.layoutId || t.effectiveConfig.layoutId);
    if (filter === 'unbound') return !t.binding.layoutId && !t.effectiveConfig.layoutId;
    if (filter === '750') return t.width >= 600;
    if (filter === '420') return t.width >= 350 && t.width < 600;
    if (filter === '266') return t.width < 350;
    return true;
  });

  const openSettings = (tag: TagWithBindingDto) => {
    const bwOnly = isTagBwOnly(tag);
    setEditingTag(tag);
    setFormState({
      layoutId: tag.binding.layoutId ?? '',
      pinnedApId: tag.binding.pinnedApId ?? '',
      enabled: tag.binding.enabled,
      schedule: tag.binding.schedule ?? DEFAULT_TAG_SCHEDULE,
      triggerBindings: (tag.binding.triggerBindings ?? []).map((tb) => ({
        triggerId: tb.triggerId,
        layoutId: tb.layoutId ?? null,
        scheduleMode: tb.scheduleMode ?? 'inherit',
        schedule: tb.schedule ?? null,
        colorMode: bwOnly && tb.colorMode === 'bwr' ? 'inherit' : (tb.colorMode ?? 'inherit'),
        rotate: tb.rotate ?? null,
        lut: typeof tb.lut === 'number' ? tb.lut : null,
        dither: tb.dither ?? null,
        invert: typeof tb.invert === 'boolean' ? tb.invert : null,
        checkinIntervalSec: typeof tb.checkinIntervalSec === 'number' ? tb.checkinIntervalSec : null,
        livePushEnabled: typeof tb.livePushEnabled === 'boolean' ? tb.livePushEnabled : null,
        livePushCooldownSec: typeof tb.livePushCooldownSec === 'number' ? tb.livePushCooldownSec : null,
      })),
      colorMode: bwOnly && tag.binding.colorMode === 'bwr' ? 'inherit' : tag.binding.colorMode,
      rotate: tag.binding.rotate,
      lut: typeof tag.binding.lut === 'number' ? tag.binding.lut : 1,
      dither: tag.binding.dither,
      invert: tag.binding.invert,
      checkinIntervalSec:
        typeof tag.binding.checkinIntervalSec === 'number' ? tag.binding.checkinIntervalSec : -1,
      selectiveMode: tag.binding.selectiveMode === 'full_only' ? 'full_only' : 'auto',
      selectiveFullInterval:
        typeof tag.binding.selectiveFullInterval === 'number' ? tag.binding.selectiveFullInterval : 10,
      livePushEnabled: Boolean(tag.binding.livePushEnabled),
      livePushCooldownSec:
        typeof tag.binding.livePushCooldownSec === 'number' ? tag.binding.livePushCooldownSec : 60,
    });
    settingsDialogRef.current?.showModal();
  };

  useEffect(() => {
    const dlg = settingsDialogRef.current;
    if (!dlg) return;
    const onClose = () => {
      dlg.returnValue = '';
    };
    dlg.addEventListener('close', onClose);
    return () => dlg.removeEventListener('close', onClose);
  }, []);

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTag) return;
    setBusyMac(editingTag.mac);
    const bwOnly = isTagBwOnly(editingTag);
    try {
      await api.updateBinding(editingTag.mac, {
        layoutId: formState.layoutId || null,
        pinnedApId: formState.pinnedApId || null,
        enabled: formState.enabled,
        schedule: formState.schedule,
        triggerBindings: formState.triggerBindings.map((tb) => ({
          ...tb,
          colorMode: bwOnly && tb.colorMode === 'bwr' ? 'inherit' : tb.colorMode,
        })),
        colorMode: bwOnly && formState.colorMode === 'bwr' ? 'inherit' : formState.colorMode,
        rotate: formState.rotate,
        lut: formState.lut,
        dither: formState.dither,
        invert: formState.invert,
        checkinIntervalSec: formState.checkinIntervalSec,
        selectiveMode: formState.selectiveMode,
        selectiveFullInterval: formState.selectiveFullInterval,
        livePushEnabled: formState.livePushEnabled,
        livePushCooldownSec: formState.livePushCooldownSec,
      });
      settingsDialogRef.current?.close('saved');
      notify(`Updated display settings for ${editingTag.alias || editingTag.mac}`);
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyMac(null);
    }
  };

  const quickBind = async (tag: TagWithBindingDto, layoutId: string) => {
    setBusyMac(tag.mac);
    try {
      await api.updateBinding(tag.mac, { layoutId: layoutId || null });
      notify(
        layoutId
          ? `Bound ${tag.alias || tag.mac} to layout`
          : `Unbound ${tag.alias || tag.mac}`
      );
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyMac(null);
    }
  };

  const handlePush = async (tag: TagWithBindingDto, mode: DisplayPushMode) => {
    const label = tag.alias || tag.mac;
    setBusyMac(tag.mac);
    try {
      const { detail } = await api.pushTag(tag.mac, { mode });
      if (detail.action === 'pushed') {
        const sizeText = formatPayloadSize(detail.payloadBytes ?? 0);
        const fallbackNote = detail.reason?.startsWith('selective_fallback:')
          ? ` (fallback to full: ${detail.reason.slice('selective_fallback:'.length)})`
          : '';
        notify(`Pushed ${detail.formatLabel} (${sizeText}) to ${label}${fallbackNote}`);
      } else if (detail.action === 'skipped' && detail.reason === 'bitmap_unchanged') {
        notify(`No pixel changes detected for ${label} (bitmap unchanged)`);
      } else {
        notify(`${label}: ${detail.action} (${detail.reason || detail.error || ''})`);
      }
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyMac(null);
    }
  };

  const handlePushHistoryItem = async (
    tag: TagWithBindingDto,
    payloadHash: string,
    mode: 'full' | 'selective'
  ) => {
    const label = tag.alias || tag.mac;
    setBusyHistoryHash(payloadHash);
    try {
      const { detail } = await api.pushTagBlob(tag.mac, payloadHash, mode);
      if (detail.action === 'pushed') {
        const sizeText = formatPayloadSize(detail.payloadBytes ?? 0);
        const fallbackNote = detail.reason?.startsWith('selective_fallback:')
          ? ` (fallback to full: ${detail.reason.slice('selective_fallback:'.length)})`
          : '';
        notify(`Pushed ${detail.formatLabel} (${sizeText}) to ${label}${fallbackNote}`);
      } else if (detail.action === 'skipped' && detail.reason === 'bitmap_unchanged') {
        notify(`No pixel changes detected for ${label} (bitmap unchanged)`);
      } else {
        notify(`${label}: ${detail.action} (${detail.reason || detail.error || ''})`);
      }
      const res = await api.getTagHistory(tag.mac, 60);
      setHistoryItems(res.items);
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyHistoryHash(null);
    }
  };

  const handleClearTopTrigger = async (tag: TagWithBindingDto) => {
    const top = tag.activeTriggers[0];
    if (!top) return;
    setBusyMac(tag.mac);
    try {
      await api.clearTrigger(top.id);
      notify(`Cleared trigger "${top.name}"`);
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyMac(null);
    }
  };

  const addTriggerRule = () => {
    const usedIds = new Set(formState.triggerBindings.map((b) => b.triggerId));
    const nextTrig = triggers.find((i) => !usedIds.has(i.id)) ?? triggers[0];
    if (!nextTrig) {
      notify('Create at least one Trigger first.', true);
      return;
    }
    setFormState({
      ...formState,
      triggerBindings: [
        ...formState.triggerBindings,
        {
          triggerId: nextTrig.id,
          layoutId: null,
          scheduleMode: 'inherit',
          schedule: null,
          colorMode: 'inherit',
          rotate: null,
          lut: null,
          dither: null,
          invert: null,
          checkinIntervalSec: null,
          livePushEnabled: null,
          livePushCooldownSec: null,
        },
      ],
    });
  };

  const openHistory = async (tag: TagWithBindingDto) => {
    setHistoryTag(tag);
    setHistoryItems([]);
    setHistoryLoading(true);
    historyDialogRef.current?.showModal();
    try {
      const res = await api.getTagHistory(tag.mac, 60);
      setHistoryItems(res.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setHistoryLoading(false);
    }
  };

  return (
    <div>
      {/* Bound Displays Current Content Showcase */}
      <section className="showcase-panel" aria-labelledby={`${uid}-showcase-title`}>
        <div className="section-header" style={{ marginBottom: 0 }}>
          <div>
            <h2 id={`${uid}-showcase-title`} className="section-title">
              Bound Displays — Active Screen Previews ({boundTags.length})
            </h2>
            <p className="section-subtitle">
              Live WYSIWYG previews of every e-paper display currently bound to a layout.
            </p>
          </div>
          <button type="button" className="btn" onClick={onSync} disabled={syncing}>
            <RefreshCw size={15} /> {syncing ? 'Syncing AP…' : 'Sync AP Tags'}
          </button>
        </div>

        {boundTags.length === 0 ? (
          <div className="epd-placeholder">
            No displays are bound yet. Use the &ldquo;Layout Binding&rdquo; selector on any display card below to bind
            it to a layout and preview it here immediately.
          </div>
        ) : (
          <div className="showcase-grid">
            {boundTags.map((t) => {
              const hasActiveTrig = t.activeTriggers.length > 0;
              const topTrig = t.activeTriggers[0];
              const layoutOwnedByTrig = Boolean(t.effectiveConfig.layoutOwnerTriggerId);
              return (
              <div className={`card ${hasActiveTrig ? 'interrupted' : ''}`} key={`bound-${t.mac}`}>
                <div className="card-head">
                  <div>
                    <h3 className="card-title">{t.alias || t.mac}</h3>
                    <div className="mono">
                      {t.width}×{t.height} ·{' '}
                      {hasActiveTrig
                        ? `${t.activeTriggers.map((tr) => tr.name).join(' + ')} → ${t.effectiveConfig.layoutName || 'Unbound'}${layoutOwnedByTrig && t.boundLayoutName ? ` · base: ${t.boundLayoutName}` : ''}`
                        : t.boundLayoutName}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    {t.activeApName ? (
                      <span
                        className={`badge ${t.apRouteMode === 'pinned' ? 'accent' : ''}`}
                        title={
                          t.apRouteMode === 'pinned'
                            ? `Pinned to ${t.activeApName}`
                            : `Auto-routed to freshest AP (${t.activeApName})`
                        }
                      >
                        {t.apRouteMode === 'pinned' ? <Pin size={10} /> : <Radio size={10} />}
                        {t.activeApName}
                      </span>
                    ) : (
                      <span className="badge warn">No AP</span>
                    )}
                    {hasActiveTrig && (
                      <span className="badge err" title={t.activeTriggers.map((tr) => `${tr.name}: ${tr.overridesSummary.join(', ') || 'no overrides'}`).join('\n')}>
                        <Zap size={11} /> {t.activeTriggers.length} Trigger{t.activeTriggers.length > 1 ? 's' : ''}
                      </span>
                    )}
                    {previewStatusBadge(t.previewStatus)}
                  </div>
                </div>

                <div className="epd-frame">
                  {t.currentPreviewUrl ? (
                    <img
                      src={withApiBase(t.currentPreviewUrl)}
                      alt={`E-paper screen preview for ${t.alias || t.mac}`}
                      loading="lazy"
                    />
                  ) : (
                    <div className="epd-placeholder">Rendering preview…</div>
                  )}
                </div>

                <div className="meta-row">
                  <span>Color: {formatColorModeLabel(t.effectiveConfig.colorMode)}</span>
                  <span>Rot: {t.effectiveConfig.rotate * 90}°</span>
                  <span>LUT: {t.effectiveConfig.lut}</span>
                  {t.effectiveConfig.checkinIntervalSec >= 0 && (
                    <span>
                      Check-in: {t.effectiveConfig.checkinIntervalSec === 0 ? 'AP default' : `${t.effectiveConfig.checkinIntervalSec}s`}
                    </span>
                  )}
                  {t.effectiveConfig.livePushEnabled && (
                    <span className="badge ok">HA Live ({t.effectiveConfig.livePushCooldownSec}s)</span>
                  )}
                  {t.effectiveConfig.layoutId && (
                    <span>{t.effectiveConfig.schedule ? summarizeSchedule(t.effectiveConfig.schedule) : 'Schedule paused'}</span>
                  )}
                  {t.binding.triggerBindings.length > 0 && (
                    <span className="badge">
                      <Zap size={10} /> {t.binding.triggerBindings.length} trigger rule(s)
                    </span>
                  )}
                  {((t.capabilities & CAP_SUPPORTS_SELECTIVE) !== 0 || t.binding.selectiveMode === 'full_only') && (
                    <span>
                      Selective:{' '}
                      {t.binding.selectiveMode === 'full_only'
                        ? 'Full only'
                        : t.binding.selectiveFullInterval === 0
                          ? 'Auto (no cap)'
                          : `Auto (every ${t.binding.selectiveFullInterval})`}
                    </span>
                  )}
                  {t.binding.lastPushBytes && (
                    <span>
                      Last:{' '}
                      <span className={formatLabelBadgeClass(t.binding.lastPushFormat)}>
                        {t.binding.lastPushFormat}
                      </span>{' '}
                      {formatPayloadSize(t.binding.lastPushBytes)}
                    </span>
                  )}
                </div>

                <div className="card-actions">
                  <PushSplitButton
                    tag={t}
                    disabled={busyMac === t.mac || !t.effectiveConfig.layoutId}
                    onPush={(mode) => handlePush(t, mode)}
                  />
                  {topTrig && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={busyMac === t.mac}
                      onClick={() => handleClearTopTrigger(t)}
                      title={`Clear trigger "${topTrig.name}"`}
                    >
                      <XCircle size={13} /> Clear {topTrig.name}
                    </button>
                  )}
                  {t.binding.layoutId && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onEditLayout(t.binding.layoutId!)}
                    >
                      <Pencil size={13} /> Edit Layout
                    </button>
                  )}
                  <button type="button" className="btn btn-sm" onClick={() => openSettings(t)}>
                    <Sliders size={13} /> Settings
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => openHistory(t)}>
                    <History size={13} /> History ({t.historyCount})
                  </button>
                </div>
              </div>
              );
            })}
          </div>
        )}
      </section>

      {/* All OEPL AP Displays */}
      <div className="section-header">
        <div>
          <h2 className="section-title">All Connected Displays ({tags.length})</h2>
          <p className="section-subtitle">
            Synced from OEPL AP. Bind each tag to a Layout and customize color mode, rotation, LUT, or dither.
          </p>
        </div>

        <div className="filter-bar" role="group" aria-label="Filter displays">
          {(
            [
              ['all', `All (${tags.length})`],
              ['bound', `Bound (${boundTags.length})`],
              ['unbound', `Unbound (${tags.length - boundTags.length})`],
              ['750', '7.5" (800×480)'],
              ['420', '4.2" (400×300)'],
              ['266', '2.66" (296×152)'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`chip ${filter === key ? 'active' : ''}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {aps.length > 1 && (
        <div className="filter-bar" role="group" aria-label="Filter by Access Point" style={{ marginBottom: '0.9rem' }}>
          <button
            type="button"
            className={`chip ${apFilter === 'all' ? 'active' : ''}`}
            onClick={() => setApFilter('all')}
          >
            All APs ({tags.length})
          </button>
          {aps.map((ap) => (
            <button
              key={ap.id}
              type="button"
              className={`chip ${apFilter === ap.id ? 'active' : ''}`}
              onClick={() => setApFilter(ap.id)}
            >
              {ap.name} ({ap.activeTags})
            </button>
          ))}
        </div>
      )}

      <div className="cards-grid">
        {filteredTags.map((t) => {
          const topTrig = t.activeTriggers[0];
          return (
          <article className={`card ${t.activeTriggers.length > 0 ? 'interrupted' : ''}`} key={t.mac}>
            <div className="card-head">
              <div>
                <h3 className="card-title">{t.alias || t.mac}</h3>
                <div className="mono">
                  {t.mac} · {t.typeName} ({t.width}×{t.height} {t.hwColor})
                </div>
              </div>
              <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                {t.activeApName ? (
                  <span
                    className={`badge ${t.apRouteMode === 'pinned' ? 'accent' : ''}`}
                    title={
                      t.apRouteMode === 'pinned'
                        ? `Pinned to ${t.activeApName}`
                        : `Auto-routed to freshest AP (${t.activeApName})`
                    }
                  >
                    {t.apRouteMode === 'pinned' ? <Pin size={10} /> : <Radio size={10} />}
                    {t.activeApName}
                  </span>
                ) : (
                  <span className="badge warn">No AP</span>
                )}
                {t.activeTriggers.map((tr) => (
                  <span className="badge err" key={tr.id} title={tr.reason || tr.overridesSummary.join(', ') || undefined}>
                    <Zap size={11} /> {tr.name}
                  </span>
                ))}
                {previewStatusBadge(t.previewStatus)}
              </div>
            </div>

            <div className="epd-frame">
              {t.currentPreviewUrl ? (
                <img
                  src={withApiBase(t.currentPreviewUrl)}
                  alt={`Preview for ${t.alias || t.mac}`}
                  loading="lazy"
                />
              ) : (
                <div className="epd-placeholder">
                  Unbound display ({t.width}×{t.height} {t.hwColor})
                </div>
              )}
            </div>

            <div className="meta-row">
              <span>
                <Battery size={13} style={{ verticalAlign: '-2px' }} /> {(t.batteryMv / 1000).toFixed(2)}V
              </span>
              <span>
                <Wifi size={13} style={{ verticalAlign: '-2px' }} /> {t.rssi} dBm (LQI {t.lqi})
              </span>
              <span>{t.temperature}°C</span>
              {t.apObservations.length > 1 && (
                <span
                  className="badge"
                  title={t.apObservations
                    .map(
                      (o) =>
                        `${o.apName}: ${o.rssi} dBm${o.estimatedLastSeenAt ? ` · ${new Date(o.estimatedLastSeenAt).toLocaleTimeString()}` : ''}`
                    )
                    .join('\n')}
                >
                  Seen on {t.apObservations.length} APs
                </span>
              )}
              {t.pending > 0 && <span className="badge warn">AP Pending ({t.pending})</span>}
            </div>

            <div className="field">
              <label htmlFor={`${uid}-bind-${t.mac}`}>Layout Binding</label>
              <select
                id={`${uid}-bind-${t.mac}`}
                value={t.binding.layoutId ?? ''}
                disabled={busyMac === t.mac}
                onChange={(e) => quickBind(t, e.target.value)}
              >
                <option value="">— Unbound —</option>
                {layouts.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} ({l.canvas.width}×{l.canvas.height} · {l.tileCount} tiles)
                  </option>
                ))}
              </select>
            </div>

            {t.binding.lastPushError && (
              <div className="badge err" style={{ borderRadius: 8, padding: '0.4rem 0.6rem' }}>
                Last error: {t.binding.lastPushError}
              </div>
            )}

            <div className="card-actions">
              <PushSplitButton
                tag={t}
                disabled={!t.effectiveConfig.layoutId || busyMac === t.mac}
                onPush={(mode) => handlePush(t, mode)}
              />
              {topTrig && (
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={busyMac === t.mac}
                  onClick={() => handleClearTopTrigger(t)}
                >
                  <XCircle size={13} /> Clear {topTrig.name}
                </button>
              )}
              {t.binding.layoutId && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onEditLayout(t.binding.layoutId!)}
                >
                  <Pencil size={13} /> Edit Layout
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={() => openSettings(t)}>
                <Sliders size={13} /> Settings
              </button>
              {t.historyCount > 0 && (
                <button type="button" className="btn btn-sm" onClick={() => openHistory(t)}>
                  <History size={13} /> {t.historyCount}
                </button>
              )}
            </div>
          </article>
          );
        })}
      </div>

      {/* Display Settings Modal */}
      <dialog ref={settingsDialogRef} className="wide" aria-labelledby={`${uid}-dlg-title`}>
        <div className="dialog-head">
          <h1 id={`${uid}-dlg-title`}>Display Settings — {editingTag?.alias || editingTag?.mac}</h1>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => settingsDialogRef.current?.close('cancel')}
          >
            Close
          </button>
        </div>
        <form onSubmit={saveSettings}>
          <div className="dialog-body form-grid">
            <div className="field-row">
              <div className="field">
                <label htmlFor={`${uid}-s-layout`}>Main Layout</label>
                <select
                  id={`${uid}-s-layout`}
                  autoFocus
                  value={formState.layoutId}
                  onChange={(e) => setFormState({ ...formState, layoutId: e.target.value })}
                >
                  <option value="">— Unbound —</option>
                  {layouts.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.canvas.width}×{l.canvas.height})
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor={`${uid}-s-ap`}>Access Point Routing</label>
                <select
                  id={`${uid}-s-ap`}
                  value={formState.pinnedApId}
                  onChange={(e) => setFormState({ ...formState, pinnedApId: e.target.value })}
                >
                  <option value="">
                    Auto (freshest AP
                    {editingTag?.activeApName && editingTag.apRouteMode !== 'pinned'
                      ? ` — currently ${editingTag.activeApName}`
                      : ''}
                    )
                  </option>
                  {aps.map((ap) => {
                    const obs = editingTag?.apObservations.find((o) => o.apId === ap.id);
                    const note = !ap.enabled
                      ? 'disabled'
                      : obs
                        ? `${obs.rssi} dBm`
                        : 'not seen';
                    return (
                      <option key={ap.id} value={ap.id}>
                        Pin to {ap.name} ({note})
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            <div className="inspector-section">
              <div className="inspector-section-title">Per-Tag Update Schedule</div>
              <div className="checkbox-row">
                <input
                  id={`${uid}-s-en`}
                  type="checkbox"
                  checked={formState.enabled}
                  onChange={(e) => setFormState({ ...formState, enabled: e.target.checked })}
                />
                <label htmlFor={`${uid}-s-en`}>Enable scheduled updates for this display</label>
              </div>
              <ScheduleEditor
                value={formState.schedule}
                onChange={(schedule) => setFormState({ ...formState, schedule })}
              />
            </div>

            <div className="inspector-section">
              <div className="inspector-section-head">
                <span className="inspector-section-title">
                  Trigger Overrides — Layered Config ({formState.triggerBindings.length})
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={triggers.length === 0}
                  onClick={addTriggerRule}
                >
                  <Plus size={13} /> Add Trigger Override
                </button>
              </div>
              <p className="hint" style={{ margin: '0 0 0.5rem' }}>
                Active triggers merge field-by-field from Base → lowest priority → highest priority. Leave any field on &ldquo;Inherit&rdquo; to keep the lower layer&apos;s setting without redrawing the screen.
              </p>

              {triggers.length === 0 ? (
                <div className="hint">
                  No triggers exist yet. Create triggers in the Triggers tab first.
                </div>
              ) : formState.triggerBindings.length === 0 ? (
                <div className="hint">
                  No trigger overrides configured on this display.
                </div>
              ) : (
                <div className="form-grid">
                  {formState.triggerBindings.map((rule, idx) => {
                    const updateRule = (patch: Partial<TagTriggerBindingDto>) => {
                      const next = [...formState.triggerBindings];
                      next[idx] = { ...rule, ...patch };
                      setFormState({ ...formState, triggerBindings: next });
                    };
                    const bwOnly = isTagBwOnly(editingTag);
                    return (
                      <div className="int-binding-card" key={`${rule.triggerId}-${idx}`}>
                        <div className="field-row">
                          <div className="field">
                            <label>When Trigger Is Active</label>
                            <select
                              value={rule.triggerId}
                              onChange={(e) => updateRule({ triggerId: e.target.value })}
                            >
                              {triggers.map((i) => (
                                <option key={i.id} value={i.id}>
                                  {i.name} (prio {i.priority}, max {i.maxActiveSec}s)
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="field">
                            <label>Display Layout</label>
                            <select
                              value={rule.layoutId ?? ''}
                              onChange={(e) => updateRule({ layoutId: e.target.value || null })}
                            >
                              <option value="">— Inherit (keep lower layer&apos;s layout) —</option>
                              {layouts.map((l) => (
                                <option key={l.id} value={l.id}>
                                  {l.name} ({l.canvas.width}×{l.canvas.height})
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="field-row">
                          <div className="field">
                            <label>Schedule Override</label>
                            <select
                              value={rule.scheduleMode}
                              onChange={(e) => {
                                const mode = e.target.value as TriggerScheduleMode;
                                updateRule({
                                  scheduleMode: mode,
                                  schedule: mode === 'custom' ? (rule.schedule ?? DEFAULT_TRIGGER_REFRESH_SCHEDULE) : null,
                                });
                              }}
                            >
                              <option value="inherit">Inherit</option>
                              <option value="none">Pause (One-shot / No periodic refresh)</option>
                              <option value="custom">Custom Schedule</option>
                            </select>
                          </div>
                          <div className="field">
                            <label>Check-in Interval (s)</label>
                            <input
                              type="number"
                              min={-1}
                              max={86400}
                              step={1}
                              value={rule.checkinIntervalSec ?? -1}
                              onChange={(e) => {
                                const raw = e.target.value;
                                const n = raw === '' ? -1 : Math.round(Number(raw));
                                updateRule({
                                  checkinIntervalSec: !Number.isFinite(n) || n < 0 ? null : Math.min(86400, n),
                                });
                              }}
                            />
                            <span className="hint">-1 = inherit, 0 = AP default, 5–86400 = custom</span>
                          </div>
                        </div>

                        {rule.scheduleMode === 'custom' && rule.schedule && (
                          <ScheduleEditor
                            value={rule.schedule}
                            onChange={(schedule) => updateRule({ schedule })}
                          />
                        )}

                        <div className="field-row">
                          <div className="field">
                            <label>Color Mode</label>
                            <select
                              value={bwOnly && rule.colorMode === 'bwr' ? 'inherit' : rule.colorMode}
                              onChange={(e) => updateRule({ colorMode: e.target.value as ColorOverride })}
                            >
                              <option value="inherit">Inherit</option>
                              {!bwOnly && <option value="bwr">BWR</option>}
                              <option value="bw">BW Only</option>
                            </select>
                          </div>
                          <div className="field">
                            <label>Rotation</label>
                            <select
                              value={rule.rotate === null ? '' : String(rule.rotate)}
                              onChange={(e) =>
                                updateRule({
                                  rotate: e.target.value === '' ? null : (Number(e.target.value) as Rotation),
                                })
                              }
                            >
                              <option value="">Inherit</option>
                              <option value="0">0°</option>
                              <option value="1">90°</option>
                              <option value="2">180°</option>
                              <option value="3">270°</option>
                            </select>
                          </div>
                          <div className="field">
                            <label>Refresh LUT</label>
                            <select
                              value={rule.lut === null ? '' : String(rule.lut)}
                              onChange={(e) =>
                                updateRule({ lut: e.target.value === '' ? null : Number(e.target.value) })
                              }
                            >
                              <option value="">Inherit</option>
                              <option value="0">0 — Full</option>
                              <option value="1">1 — No Repeats</option>
                              <option value="2">2 — Fast BW</option>
                              <option value="3">3 — Fast</option>
                              <option value="4">4 — Fast BWR</option>
                            </select>
                          </div>
                        </div>

                        <div className="field-row">
                          <div className="field">
                            <label>Dither</label>
                            <select
                              value={rule.dither === null ? '' : String(rule.dither)}
                              onChange={(e) =>
                                updateRule({
                                  dither: e.target.value === '' ? null : (Number(e.target.value) as DitherMode),
                                })
                              }
                            >
                              <option value="">Inherit</option>
                              <option value="0">Nearest</option>
                              <option value="1">Floyd-Steinberg</option>
                              <option value="2">Pattern</option>
                            </select>
                          </div>
                          <div className="field">
                            <label>Invert Polarity</label>
                            <select
                              value={rule.invert === null ? '' : rule.invert ? 'true' : 'false'}
                              onChange={(e) =>
                                updateRule({
                                  invert: e.target.value === '' ? null : e.target.value === 'true',
                                })
                              }
                            >
                              <option value="">Inherit</option>
                              <option value="true">Invert ON</option>
                              <option value="false">Invert OFF</option>
                            </select>
                          </div>
                          <div className="field">
                            <label>HA Live Push</label>
                            <select
                              value={rule.livePushEnabled === null ? '' : rule.livePushEnabled ? 'true' : 'false'}
                              onChange={(e) =>
                                updateRule({
                                  livePushEnabled: e.target.value === '' ? null : e.target.value === 'true',
                                })
                              }
                            >
                              <option value="">Inherit</option>
                              <option value="true">Enabled</option>
                              <option value="false">Disabled</option>
                            </select>
                          </div>
                          <div className="field">
                            <label>Live Cooldown (s)</label>
                            <input
                              type="number"
                              min={5}
                              max={3600}
                              placeholder="Inherit"
                              value={rule.livePushCooldownSec ?? ''}
                              onChange={(e) =>
                                updateRule({
                                  livePushCooldownSec: e.target.value === '' ? null : Number(e.target.value),
                                })
                              }
                            />
                          </div>
                        </div>

                        <div className="field-row" style={{ justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => {
                              setFormState({
                                ...formState,
                                triggerBindings: formState.triggerBindings.filter((_, i) => i !== idx),
                              });
                            }}
                          >
                            <Trash2 size={13} /> Remove Override
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="inspector-section">
              <div className="inspector-section-title">Base Layout Rendering &amp; Live Push Settings</div>
              <RenderingSettingsFields
                idPrefix={`${uid}-main`}
                bwOnlyTag={isTagBwOnly(editingTag)}
                value={{
                  colorMode: formState.colorMode,
                  rotate: formState.rotate,
                  lut: formState.lut,
                  dither: formState.dither,
                  invert: formState.invert,
                  checkinIntervalSec: formState.checkinIntervalSec,
                }}
                onChange={(nextSettings) =>
                  setFormState({ ...formState, ...nextSettings })
                }
              />
              <div className="field-row">
                <div className="field">
                  <label htmlFor={`${uid}-sel-mode`}>Refresh Strategy</label>
                  <select
                    id={`${uid}-sel-mode`}
                    value={formState.selectiveMode}
                    onChange={(e) =>
                      setFormState({
                        ...formState,
                        selectiveMode: e.target.value as SelectiveRefreshMode,
                      })
                    }
                  >
                    <option value="auto">Auto Selective Refresh (Default)</option>
                    <option value="full_only">Full Refresh Only</option>
                  </select>
                  {editingTag && (editingTag.capabilities & CAP_SUPPORTS_SELECTIVE) === 0 && (
                    <span className="hint">
                      Tag firmware does not advertise CAP_SUPPORTS_SELECTIVE (0x20); full refresh will be used.
                    </span>
                  )}
                </div>
                <div className="field">
                  <label htmlFor={`${uid}-sel-interval`}>Full Refresh Interval</label>
                  <input
                    id={`${uid}-sel-interval`}
                    type="number"
                    min={0}
                    max={200}
                    step={1}
                    disabled={formState.selectiveMode === 'full_only'}
                    value={formState.selectiveFullInterval}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const n = raw === '' ? 10 : Math.round(Number(raw));
                      setFormState({
                        ...formState,
                        selectiveFullInterval: Number.isFinite(n)
                          ? Math.max(0, Math.min(200, n))
                          : 10,
                      });
                    }}
                  />
                  <span className="hint">
                    Force a full refresh after N consecutive selective pushes (default 10; 0 = never).
                  </span>
                </div>
              </div>
              <div className="field-row">
                <div className="checkbox-row" style={{ alignSelf: 'end', paddingBottom: '0.45rem' }}>
                  <input
                    id={`${uid}-live-push`}
                    type="checkbox"
                    checked={formState.livePushEnabled}
                    onChange={(e) => setFormState({ ...formState, livePushEnabled: e.target.checked })}
                  />
                  <label htmlFor={`${uid}-live-push`}>Auto-push when Home Assistant entities on this tag change</label>
                </div>
                <div className="field">
                  <label htmlFor={`${uid}-live-cd`}>Live Push Cooldown (s)</label>
                  <input
                    id={`${uid}-live-cd`}
                    type="number"
                    min={5}
                    max={3600}
                    value={formState.livePushCooldownSec}
                    onChange={(e) =>
                      setFormState({
                        ...formState,
                        livePushCooldownSec: Math.max(5, Math.min(3600, Math.round(Number(e.target.value) || 60))),
                      })
                    }
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="dialog-foot">
            <button
              type="button"
              className="btn"
              onClick={() => settingsDialogRef.current?.close('cancel')}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busyMac === editingTag?.mac}>
              Save Settings
            </button>
          </div>
        </form>
      </dialog>

      {/* Historical Archived Images Modal */}
      <dialog ref={historyDialogRef} className="wide" aria-labelledby={`${uid}-hist-title`}>
        <div className="dialog-head">
          <h1 id={`${uid}-hist-title`}>Image History — {historyTag?.alias || historyTag?.mac}</h1>
          <button
            type="button"
            className="btn btn-sm"
            autoFocus
            onClick={() => historyDialogRef.current?.close('close')}
          >
            Close
          </button>
        </div>
        <div className="dialog-body">
          {historyLoading ? (
            <div className="epd-placeholder">Loading image archive…</div>
          ) : historyItems.length === 0 ? (
            <div className="epd-placeholder">No pushed images archived for this display yet.</div>
          ) : (
            <div className="history-grid">
              {historyItems.map((item) => (
                <div className="card" key={item.id} style={{ padding: '0.75rem' }}>
                  <div className="epd-frame" style={{ minHeight: 110, padding: 6 }}>
                    <img src={withApiBase(item.blob.pngUrl)} alt={`Historical push ${item.payloadHash}`} loading="lazy" />
                  </div>
                  <div className="mono">{new Date(item.pushedAt).toLocaleString()}</div>
                  <div className="meta-row">
                    <span className="badge">{item.trigger}</span>
                    <span className={formatLabelBadgeClass(item.blob.formatLabel)}>
                      {item.blob.formatLabel}
                    </span>
                    <span>{formatPayloadSize(item.blob.payloadBytes)}</span>
                  </div>
                  <div className="mono" title={item.payloadHash}>
                    md5: {item.payloadHash.slice(0, 12)}…
                  </div>
                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    {historyTag && (
                      <PushSplitButton
                        tag={historyTag}
                        label="Push"
                        disabled={busyMac === historyTag.mac || busyHistoryHash !== null}
                        onPush={(mode) => handlePushHistoryItem(historyTag, item.payloadHash, mode)}
                      />
                    )}
                    <a className="btn btn-sm" href={withApiBase(item.blob.pngUrl)} download={`${item.payloadHash}.png`}>
                      PNG
                    </a>
                    <a className="btn btn-sm" href={withApiBase(item.blob.binUrl)} download={`${item.payloadHash}.bin`}>
                      Wire Bytes (.bin)
                    </a>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </dialog>
    </div>
  );
}
