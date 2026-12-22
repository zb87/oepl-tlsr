import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookmarkPlus, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import type {
  ColorVariant,
  DitherMode,
  PluginMeta,
  PluginRecentPlaceDto,
  TileBgColor,
  TilePreviewResponse,
} from '../../../shared/types';
import { api } from '../api';
import { SchemaForm } from './SchemaForm';

interface PreviewStudioProps {
  plugins: PluginMeta[];
  onOpenPluginSettings: () => void;
  onRecentPlacesChange?: (pluginId: string, fieldKey: string, items: PluginRecentPlaceDto[]) => void;
  onPluginUpdated?: (plugin: PluginMeta) => void;
  notify: (msg: string, isError?: boolean) => void;
}

const QUICK_SIZES = [
  { label: '400×300', w: 400, h: 300 },
  { label: '200×240', w: 200, h: 240 },
  { label: '400×60', w: 400, h: 60 },
  { label: '180×140', w: 180, h: 140 },
  { label: '296×152', w: 296, h: 152 },
  { label: '800×220', w: 800, h: 220 },
];

export function PreviewStudio({
  plugins,
  onOpenPluginSettings,
  onRecentPlacesChange,
  onPluginUpdated,
  notify,
}: PreviewStudioProps) {
  const uid = useId();
  const defaultPlugin = plugins.find((p) => p.id === 'swiss-weather') ?? plugins[0];
  const [pluginId, setPluginId] = useState<string>(() => defaultPlugin?.id ?? 'swiss-weather');
  const activePlugin = plugins.find((p) => p.id === pluginId) ?? plugins[0];

  const [tileType, setTileType] = useState<string>(() => {
    const t = defaultPlugin?.tiles.find((x) => x.id === 'upcoming-vertical') ?? defaultPlugin?.tiles[0];
    return t?.id ?? '';
  });
  const activeTile = activePlugin?.tiles.find((t) => t.id === tileType) ?? activePlugin?.tiles[0];

  const [config, setConfig] = useState<Record<string, unknown>>({});
  const [scenarioId, setScenarioId] = useState<string>(() => defaultPlugin?.mockScenarios[0]?.id ?? 'live');
  const [colorMode, setColorMode] = useState<ColorVariant>('bwr');
  const [dither, setDither] = useState<'auto' | DitherMode>('auto');
  const [invert, setInvert] = useState<boolean>(false);
  const [background, setBackground] = useState<TileBgColor>('white');
  const [paddingAll, setPaddingAll] = useState<number>(4);

  const [width, setWidth] = useState<number>(200);
  const [height, setHeight] = useState<number>(220);
  const [zoom, setZoom] = useState<1 | 2>(1);

  const [selectedFieldKey, setSelectedFieldKey] = useState<string | null>(null);
  const [openFontDialogKey, setOpenFontDialogKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<TilePreviewResponse | null>(null);

  // Save Live Data as Mock UI state
  const [saveMockOpen, setSaveMockOpen] = useState(false);
  const [saveMockLabel, setSaveMockLabel] = useState('');
  const [saveMockOverwriteId, setSaveMockOverwriteId] = useState('');
  const [savingMock, setSavingMock] = useState(false);
  const [deletingMock, setDeletingMock] = useState(false);

  const builtinMocks = useMemo(
    () => (activePlugin?.mockScenarios ?? []).filter((m) => !m.isCustom),
    [activePlugin]
  );
  const customMocks = useMemo(
    () => (activePlugin?.mockScenarios ?? []).filter((m) => m.isCustom),
    [activePlugin]
  );
  const activeCustomMock = useMemo(
    () => customMocks.find((m) => m.id === scenarioId) ?? null,
    [customMocks, scenarioId]
  );
  const showSaveLiveMockControl = Boolean(
    activePlugin && activePlugin.allowCustomMocks !== false && scenarioId === 'live'
  );
  const canSaveLiveMock = Boolean(
    showSaveLiveMockControl &&
      !loading &&
      result &&
      result.scenarioId === 'live' &&
      result.pluginId === activePlugin?.id &&
      result.liveCaptureId
  );

  const dragRef = useRef<{
    mode: 'right' | 'bottom' | 'corner';
    startX: number;
    startY: number;
    startW: number;
    startH: number;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const reqSeqRef = useRef(0);

  // Sync defaults when plugin changes
  useEffect(() => {
    if (!activePlugin) return;
    setResult(null);
    setSaveMockOpen(false);
    const nextTile = activePlugin.tiles.find((t) => t.id === tileType) ?? activePlugin.tiles[0];
    if (nextTile && nextTile.id !== tileType) {
      setTileType(nextTile.id);
    }
    if (scenarioId !== 'live' && !activePlugin.mockScenarios.some((m) => m.id === scenarioId)) {
      setScenarioId(activePlugin.mockScenarios[0]?.id ?? 'live');
    }
    const defs: Record<string, unknown> = {};
    for (const f of activePlugin.dataConfigSchema) defs[f.key] = f.default;
    if (nextTile) {
      for (const f of nextTile.configSchema) defs[f.key] = f.default;
    }
    setConfig(defs);
  }, [activePlugin?.id]);

  // Repair scenarioId if a previously selected custom mock was deleted
  useEffect(() => {
    if (!activePlugin || scenarioId === 'live') return;
    if (!activePlugin.mockScenarios.some((m) => m.id === scenarioId)) {
      setScenarioId(activePlugin.mockScenarios[0]?.id ?? 'live');
    }
  }, [activePlugin, scenarioId]);

  // Sync tile-specific defaults when tileType changes within same plugin
  useEffect(() => {
    setSelectedFieldKey(null);
    setOpenFontDialogKey(null);
    if (!activePlugin || !activeTile) return;
    setConfig((prev) => {
      const next: Record<string, unknown> = {};
      for (const f of activePlugin.dataConfigSchema) {
        next[f.key] = prev[f.key] !== undefined ? prev[f.key] : f.default;
      }
      for (const f of activeTile.configSchema) {
        next[f.key] = prev[f.key] !== undefined ? prev[f.key] : f.default;
      }
      return next;
    });
  }, [activeTile?.id]);

  const runPreview = useCallback(async () => {
    if (!activePlugin || !activeTile) return;
    if (scenarioId !== 'live' && !activePlugin.mockScenarios.some((m) => m.id === scenarioId)) {
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const res = await api.renderTilePreview({
        pluginId: activePlugin.id,
        tileType: activeTile.id,
        config,
        scenarioId,
        width,
        height,
        colorMode,
        dither: dither === 'auto' ? undefined : dither,
        invert,
        background,
        padding: { top: paddingAll, right: paddingAll, bottom: paddingAll, left: paddingAll },
      });
      if (reqSeqRef.current === seq) {
        setResult(res);
      }
    } catch (err) {
      if (reqSeqRef.current === seq) {
        setResult((prev) =>
          prev && prev.pluginId === activePlugin.id
            ? { ...prev, liveCaptureId: undefined }
            : null
        );
        setSaveMockOpen(false);
        notify(err instanceof Error ? err.message : String(err), true);
      }
    } finally {
      if (reqSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [
    activePlugin,
    activeTile,
    config,
    scenarioId,
    width,
    height,
    colorMode,
    dither,
    invert,
    background,
    paddingAll,
    notify,
  ]);

  useEffect(() => {
    if (isDragging) return;
    const timer = window.setTimeout(() => {
      void runPreview();
    }, 180);
    const openSaveMockForm = () => {
    if (!activePlugin || !result) return;
    const defaultLabel = (result.summary || `${activePlugin.name} Snapshot`).trim().slice(0, 60);
    setSaveMockLabel(defaultLabel);
    setSaveMockOverwriteId('');
    setSaveMockOpen(true);
  };

  const handleSaveLiveAsMock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePlugin || !result?.liveCaptureId) return;
    const label = saveMockLabel.trim();
    if (!label) {
      notify('Please enter a name for the saved mock scenario', true);
      return;
    }
    setSavingMock(true);
    try {
      const res = await api.savePluginMock(activePlugin.id, {
        label,
        captureId: result.liveCaptureId,
        config,
        ...(saveMockOverwriteId ? { overwriteId: saveMockOverwriteId } : {}),
      });
      onPluginUpdated?.(res.plugin);
      setSaveMockOpen(false);
      setScenarioId(res.scenario.id);
      notify(
        saveMockOverwriteId
          ? `Updated saved mock "${res.scenario.label}"`
          : `Saved live data as mock "${res.scenario.label}"`
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSavingMock(false);
    }
  };

  const handleDeleteCustomMock = async () => {
    if (!activePlugin || !activeCustomMock) return;
    if (!window.confirm(`Delete saved mock "${activeCustomMock.label}"?`)) return;
    setDeletingMock(true);
    try {
      const res = await api.deletePluginMock(activePlugin.id, activeCustomMock.id);
      const fallbackScenario = res.plugin.mockScenarios[0]?.id ?? 'live';
      setScenarioId(fallbackScenario);
      onPluginUpdated?.(res.plugin);
      notify(`Deleted saved mock "${activeCustomMock.label}"`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setDeletingMock(false);
    }
  };

  return () => window.clearTimeout(timer);
  }, [runPreview, isDragging, plugins]);

  const startResize = (mode: 'right' | 'bottom' | 'corner', e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      startW: width,
      startH: height,
    };
  };

  const moveResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = Math.round((e.clientX - d.startX) / zoom);
    const dy = Math.round((e.clientY - d.startY) / zoom);
    if (d.mode === 'right' || d.mode === 'corner') {
      setWidth(Math.max(40, Math.min(1200, d.startW + dx)));
    }
    if (d.mode === 'bottom' || d.mode === 'corner') {
      setHeight(Math.max(24, Math.min(900, d.startH + dy)));
    }
  };

  const endResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      dragRef.current = null;
      setIsDragging(false);
    }
  };

  const openSaveMockForm = () => {
    if (!activePlugin || !result) return;
    const defaultLabel = (result.summary || `${activePlugin.name} Snapshot`).trim().slice(0, 60);
    setSaveMockLabel(defaultLabel);
    setSaveMockOverwriteId('');
    setSaveMockOpen(true);
  };

  const handleSaveLiveAsMock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePlugin || !result?.liveCaptureId) return;
    const label = saveMockLabel.trim();
    if (!label) {
      notify('Please enter a name for the saved mock scenario', true);
      return;
    }
    setSavingMock(true);
    try {
      const res = await api.savePluginMock(activePlugin.id, {
        label,
        captureId: result.liveCaptureId,
        config,
        ...(saveMockOverwriteId ? { overwriteId: saveMockOverwriteId } : {}),
      });
      onPluginUpdated?.(res.plugin);
      setSaveMockOpen(false);
      setScenarioId(res.scenario.id);
      notify(
        saveMockOverwriteId
          ? `Updated saved mock "${res.scenario.label}"`
          : `Saved live data as mock "${res.scenario.label}"`
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSavingMock(false);
    }
  };

  const handleDeleteCustomMock = async () => {
    if (!activePlugin || !activeCustomMock) return;
    if (!window.confirm(`Delete saved mock "${activeCustomMock.label}"?`)) return;
    setDeletingMock(true);
    try {
      const res = await api.deletePluginMock(activePlugin.id, activeCustomMock.id);
      const fallbackScenario = res.plugin.mockScenarios[0]?.id ?? 'live';
      setScenarioId(fallbackScenario);
      onPluginUpdated?.(res.plugin);
      notify(`Deleted saved mock "${activeCustomMock.label}"`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setDeletingMock(false);
    }
  };

  return (
    <div className="studio-layout">
      {/* Left Sidebar: Single Tile Controls */}
      <aside className="studio-sidebar">
        <div className="studio-sidebar-head">
          <h3 className="card-title">Tile Inspector</h3>
          <button type="button" className="btn btn-sm" onClick={onOpenPluginSettings}>
            <Settings2 size={13} /> Global
          </button>
        </div>

        <div className="form-grid">
          <div className="field">
            <label htmlFor={`${uid}-plugin`}>Plugin</label>
            <select
              id={`${uid}-plugin`}
              value={activePlugin?.id ?? ''}
              onChange={(e) => setPluginId(e.target.value)}
            >
              {plugins.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          {activePlugin && (
            <div className="field">
              <label htmlFor={`${uid}-tile`}>Tile Type</label>
              <select
                id={`${uid}-tile`}
                value={activeTile?.id ?? ''}
                onChange={(e) => setTileType(e.target.value)}
              >
                {activePlugin.tiles.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              {activeTile && <span className="hint">{activeTile.description}</span>}
            </div>
          )}

          <div className="field">
            <label htmlFor={`${uid}-scen`}>Data Scenario</label>
            <div className="scenario-row">
              <select
                id={`${uid}-scen`}
                value={scenarioId}
                onChange={(e) => {
                  setSaveMockOpen(false);
                  setScenarioId(e.target.value);
                }}
              >
                <option value="live">
                  {builtinMocks.length === 0 && customMocks.length === 0 && activePlugin?.allowCustomMocks === false
                    ? 'Live Data (Always Live)'
                    : 'Live Upstream API Data'}
                </option>
                {customMocks.length > 0 ? (
                  <>
                    {builtinMocks.length > 0 && (
                      <optgroup label="Built-in Mocks">
                        {builtinMocks.map((m) => (
                          <option key={m.id} value={m.id}>
                            Mock: {m.label}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label="Saved Live Snapshots">
                      {customMocks.map((m) => (
                        <option key={m.id} value={m.id}>
                          Saved: {m.label}
                        </option>
                      ))}
                    </optgroup>
                  </>
                ) : (
                  builtinMocks.map((m) => (
                    <option key={m.id} value={m.id}>
                      Mock: {m.label}
                    </option>
                  ))
                )}
              </select>
              {activeCustomMock && (
                <button
                  type="button"
                  className="btn btn-sm"
                  title={`Delete saved mock "${activeCustomMock.label}"`}
                  aria-label={`Delete saved mock ${activeCustomMock.label}`}
                  disabled={deletingMock}
                  onClick={() => void handleDeleteCustomMock()}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>

            {showSaveLiveMockControl && !saveMockOpen && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ marginTop: '0.35rem', alignSelf: 'flex-start' }}
                disabled={!canSaveLiveMock}
                onClick={openSaveMockForm}
              >
                <BookmarkPlus size={13} /> Save Live Data as Mock
              </button>
            )}

            {saveMockOpen && canSaveLiveMock && (
              <form className="save-mock-panel" onSubmit={(e) => void handleSaveLiveAsMock(e)}>
                <div className="field">
                  <label htmlFor={`${uid}-mock-name`}>Snapshot Name</label>
                  <input
                    id={`${uid}-mock-name`}
                    type="text"
                    maxLength={80}
                    required
                    value={saveMockLabel}
                    placeholder="e.g. Morning Rush HB"
                    onChange={(e) => setSaveMockLabel(e.target.value)}
                  />
                </div>
                {customMocks.length > 0 && (
                  <div className="field">
                    <label htmlFor={`${uid}-mock-ov`}>Save Target</label>
                    <select
                      id={`${uid}-mock-ov`}
                      value={saveMockOverwriteId}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSaveMockOverwriteId(val);
                        const found = customMocks.find((m) => m.id === val);
                        if (found) setSaveMockLabel(found.label);
                      }}
                    >
                      <option value="">Create new saved mock</option>
                      {customMocks.map((m) => (
                        <option key={m.id} value={m.id}>
                          Overwrite: {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="save-mock-actions">
                  <button type="submit" className="btn btn-sm btn-primary" disabled={savingMock}>
                    {savingMock ? 'Saving…' : saveMockOverwriteId ? 'Overwrite Mock' : 'Save Mock'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={savingMock}
                    onClick={() => setSaveMockOpen(false)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>

          <div className="field-row">
            <div className="field">
              <label htmlFor={`${uid}-cm`}>Color Mode</label>
              <select
                id={`${uid}-cm`}
                value={colorMode}
                onChange={(e) => setColorMode(e.target.value as ColorVariant)}
              >
                <option value="bwr">BWR (3-Color)</option>
                <option value="bw">BW (1-bpp)</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor={`${uid}-bg`}>Background</label>
              <select
                id={`${uid}-bg`}
                value={background}
                onChange={(e) => setBackground(e.target.value as TileBgColor)}
              >
                <option value="white">White</option>
                <option value="black">Black</option>
                <option value="red">Red</option>
              </select>
            </div>
          </div>

          <div className="field-row">
            <div className="field">
              <label htmlFor={`${uid}-dith`}>Dither</label>
              <select
                id={`${uid}-dith`}
                value={String(dither)}
                onChange={(e) => {
                  const v = e.target.value;
                  setDither(v === 'auto' ? 'auto' : (Number(v) as DitherMode));
                }}
              >
                <option value="auto">Tile Default</option>
                <option value="0">0 — Nearest</option>
                <option value="1">1 — Floyd-Steinberg</option>
                <option value="2">2 — Ordered</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor={`${uid}-pad`}>Padding (px)</label>
              <input
                id={`${uid}-pad`}
                type="number"
                min={0}
                max={32}
                value={paddingAll}
                onChange={(e) => setPaddingAll(Math.max(0, Math.min(32, Number(e.target.value) || 0)))}
              />
            </div>
          </div>

          <div className="checkbox-row">
            <input
              id={`${uid}-inv`}
              type="checkbox"
              checked={invert}
              onChange={(e) => setInvert(e.target.checked)}
            />
            <label htmlFor={`${uid}-inv`}>Invert Polarity</label>
          </div>

          {activePlugin && activePlugin.dataConfigSchema.length > 0 && (
            <div className="inspector-section">
              <div className="inspector-section-title">Data Override</div>
              <SchemaForm
                schema={activePlugin.dataConfigSchema}
                value={config}
                globalDefaults={activePlugin.globalConfig}
                pluginId={activePlugin.id}
                recentPlacesByField={activePlugin.recentPlaces}
                onRecentPlacesChange={
                  onRecentPlacesChange
                    ? (fieldKey, items) => onRecentPlacesChange(activePlugin.id, fieldKey, items)
                    : undefined
                }
                companionSchema={activeTile?.configSchema}
                onChange={setConfig}
                notify={notify}
              />
            </div>
          )}

          {activeTile && activeTile.configSchema.length > 0 && (
            <div className="inspector-section">
              <div className="inspector-section-title">Tile Settings</div>
              <SchemaForm
                schema={activeTile.configSchema}
                value={config}
                pluginId={activePlugin?.id}
                recentPlacesByField={activePlugin?.recentPlaces}
                onRecentPlacesChange={
                  activePlugin && onRecentPlacesChange
                    ? (fieldKey, items) => onRecentPlacesChange(activePlugin.id, fieldKey, items)
                    : undefined
                }
                companionSchema={activeTile.configSchema}
                onChange={setConfig}
                selectedFieldKey={selectedFieldKey}
                openFontDialogKey={openFontDialogKey}
                onSelectField={setSelectedFieldKey}
                onFontDialogHandled={() => setOpenFontDialogKey(null)}
                notify={notify}
              />
            </div>
          )}

          <button type="button" className="btn btn-primary" onClick={() => void runPreview()} disabled={loading}>
            <RefreshCw size={15} /> {loading ? 'Rendering…' : 'Render Tile'}
          </button>
        </div>
      </aside>

      {/* Right Stage: Single Resizable Tile Window */}
      <section className="studio-main">
        <div className="canvas-toolbar">
          <div className="canvas-toolbar-group">
            <label className="dim-input-group">
              <span>W</span>
              <input
                aria-label="Preview width"
                type="number"
                min={40}
                max={1200}
                value={width}
                onChange={(e) => setWidth(Math.max(40, Math.min(1200, Number(e.target.value) || 40)))}
              />
            </label>
            <span>×</span>
            <label className="dim-input-group">
              <span>H</span>
              <input
                aria-label="Preview height"
                type="number"
                min={24}
                max={900}
                value={height}
                onChange={(e) => setHeight(Math.max(24, Math.min(900, Number(e.target.value) || 24)))}
              />
            </label>
            <div className="filter-bar">
              {QUICK_SIZES.map((q) => (
                <button
                  key={q.label}
                  type="button"
                  className={`chip ${width === q.w && height === q.h ? 'active' : ''}`}
                  onClick={() => {
                    setWidth(q.w);
                    setHeight(q.h);
                  }}
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>

          <div className="canvas-toolbar-group">
            <div className="filter-bar">
              {([1, 2] as const).map((z) => (
                <button
                  key={z}
                  type="button"
                  className={`chip ${zoom === z ? 'active' : ''}`}
                  onClick={() => setZoom(z)}
                >
                  {z}×
                </button>
              ))}
            </div>
            {result && (
              <span className="badge ok">
                {result.width}×{result.height} · {result.formatLabel} · {(result.payloadBytes / 1024).toFixed(1)} KB
              </span>
            )}
          </div>
        </div>

        <div className="free-resize-stage">
          <div
            className={`resizable-tile-frame ${isDragging ? 'is-dragging' : ''}`}
            style={{
              width: width * zoom,
              height: height * zoom,
            }}
          >
            {result && !isDragging ? (
              <>
                <img
                  src={result.pngDataUrl}
                  alt={`Tile preview ${width}×${height}`}
                  style={{ width: width * zoom, height: height * zoom }}
                  draggable={false}
                />
                {(result.textHitBoxes ?? [])
                  .filter((hb) => hb.width >= 4 && hb.height >= 4)
                  .map((hb, idx) => (
                    <button
                      key={`${hb.fieldKey}-${idx}`}
                      type="button"
                      className={`preview-text-hitbox ${hb.kind === 'icon' ? 'is-icon' : ''} ${selectedFieldKey === hb.fieldKey ? 'selected' : ''}`}
                      title={
                        hb.kind === 'icon'
                          ? `${hb.label} — Click to select, double-click to edit size`
                          : `${hb.label} — Click to select, double-click to edit font`
                      }
                      aria-label={hb.kind === 'icon' ? `Select icon: ${hb.label}` : `Select text box: ${hb.label}`}
                      style={{
                        left: `${(hb.x / width) * 100}%`,
                        top: `${(hb.y / height) * 100}%`,
                        width: `${(hb.width / width) * 100}%`,
                        height: `${(hb.height / height) * 100}%`,
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedFieldKey(hb.fieldKey);
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setSelectedFieldKey(hb.fieldKey);
                        setOpenFontDialogKey(hb.fieldKey);
                      }}
                    />
                  ))}
              </>
            ) : (
              <div className="resizable-tile-placeholder">
                <span>{width} × {height} px</span>
              </div>
            )}

            <div className="resizable-dim-hud">
              {width} × {height} px
            </div>

            {/* Drag handles */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize tile width"
              className="resize-handle-right"
              onPointerDown={(e) => startResize('right', e)}
              onPointerMove={moveResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
            />
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize tile height"
              className="resize-handle-bottom"
              onPointerDown={(e) => startResize('bottom', e)}
              onPointerMove={moveResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
            />
            <div
              role="button"
              tabIndex={0}
              aria-label="Resize tile width and height"
              className="resize-handle-corner"
              onPointerDown={(e) => startResize('corner', e)}
              onPointerMove={moveResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
              onKeyDown={(e) => {
                const step = e.shiftKey ? 20 : 4;
                if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  setWidth((w) => Math.min(1200, w + step));
                } else if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  setWidth((w) => Math.max(40, w - step));
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setHeight((h) => Math.min(900, h + step));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setHeight((h) => Math.max(24, h - step));
                }
              }}
            />
          </div>
        </div>

        <div className="canvas-hint-bar">
          <span>Drag edge/corner handles to resize · Click a text box or icon on the preview to edit</span>
          {result?.summary && <span className="mono">{result.summary}</span>}
        </div>
      </section>
    </div>
  );
}
