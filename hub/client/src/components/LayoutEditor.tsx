import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  ChevronRight,
  Columns2,
  CopyPlus,
  RefreshCw,
  RotateCw,
  Rows2,
  Save,
  Send,
  Settings2,
  Trash2,
} from 'lucide-react';
import {
  collectTileNodes,
  computeSplitPixelMetrics,
  createEmptyTileNode,
  deleteTileNode,
  findNodeById,
  findNodePath,
  normalizeLayoutCanvas,
  normalizeLayoutStyle,
  normalizeSplitGap,
  normalizeSplitRatio,
  normalizeTileBoxStyle,
  solveLayoutGeometry,
  splitRatioFromFirstPx,
  splitRatioFromSecondPx,
  splitTileNode,
  swapSplitChildren,
  updateNodeById,
} from '../../../shared/layoutTree';
import type {
  DividerColor,
  LayoutCanvasSpec,
  LayoutDto,
  LayoutNode,
  LayoutPreviewResponse,
  LayoutStyle,
  PluginMeta,
  PluginRecentPlaceDto,
  SplitDirection,
  SplitDividerOverride,
  TagWithBindingDto,
  TileBgColor,
  TileBoxStyle,
  TilePadding,
} from '../../../shared/types';
import { api } from '../api';
import { LayoutTreeCanvas } from './LayoutTreeCanvas';
import { SchemaForm } from './SchemaForm';

const TILE_CLIPBOARD_STORAGE_KEY = 'epaper-hub:tile-clipboard';

interface TileSettingsClipboardPayload {
  type: 'epaper-hub-tile-settings';
  version: 1;
  pluginId: string | null;
  tileType: string | null;
  config: Record<string, unknown>;
  style?: TileBoxStyle;
}

function parseTileClipboardPayload(raw: string): TileSettingsClipboardPayload | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.type !== 'epaper-hub-tile-settings') return null;
    const pluginId = typeof obj.pluginId === 'string' ? obj.pluginId : null;
    const tileType = typeof obj.tileType === 'string' ? obj.tileType : null;
    const config =
      obj.config && typeof obj.config === 'object' && !Array.isArray(obj.config)
        ? (structuredClone(obj.config) as Record<string, unknown>)
        : {};
    const style =
      obj.style && typeof obj.style === 'object' && !Array.isArray(obj.style)
        ? normalizeTileBoxStyle(obj.style as TileBoxStyle)
        : undefined;
    return { type: 'epaper-hub-tile-settings', version: 1, pluginId, tileType, config, style };
  } catch {
    return null;
  }
}

interface LayoutEditorProps {
  initialLayout: LayoutDto | null;
  plugins: PluginMeta[];
  tags: TagWithBindingDto[];
  onClose: () => void;
  onSaved: (saved: LayoutDto) => void;
  onOpenPluginSettings: () => void;
  onRecentPlacesChange?: (pluginId: string, fieldKey: string, items: PluginRecentPlaceDto[]) => void;
  notify: (msg: string, isError?: boolean) => void;
}

const CANVAS_PRESETS = [
  { id: '420', label: '4.2" (400×300)', width: 400, height: 300 },
  { id: '750', label: '7.5" (800×480)', width: 800, height: 480 },
  { id: '266', label: '2.66" (296×152)', width: 296, height: 152 },
  { id: '213', label: '2.13" (250×128)', width: 250, height: 128 },
];

export function LayoutEditor({
  initialLayout,
  plugins,
  tags,
  onClose,
  onSaved,
  onOpenPluginSettings,
  onRecentPlacesChange,
  notify,
}: LayoutEditorProps) {
  const uid = useId();
  const isNew = !initialLayout;

  const [name, setName] = useState<string>(initialLayout?.name ?? 'New Custom Layout');
  const [canvas, setCanvas] = useState<LayoutCanvasSpec>(() =>
    normalizeLayoutCanvas(initialLayout?.canvas ?? { presetId: '420', width: 400, height: 300, colorMode: 'bwr' })
  );
  const [style, setStyle] = useState<LayoutStyle>(() =>
    normalizeLayoutStyle(initialLayout?.style ?? { dividerStyle: 'solid' })
  );
  const [tree, setTree] = useState<LayoutNode>(() =>
    initialLayout?.tree ?? createEmptyTileNode()
  );

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(() => {
    const firstTile = collectTileNodes(initialLayout?.tree ?? createEmptyTileNode())[0];
    return firstTile?.id ?? null;
  });
  const [selectedFieldKey, setSelectedFieldKey] = useState<string | null>(null);
  const [openFontDialogKey, setOpenFontDialogKey] = useState<string | null>(null);
  const [useMock, setUseMock] = useState<boolean>(true);
  const [mockScenarioByPlugin, setMockScenarioByPlugin] = useState<Record<string, string>>({});
  const [zoom, setZoom] = useState<'fit' | '1x' | '2x'>('fit');

  const [preview, setPreview] = useState<LayoutPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);

  // Test Push Dialog
  const pushDialogRef = useRef<HTMLDialogElement>(null);
  const [pushMac, setPushMac] = useState<string>(() => tags[0]?.mac ?? '');
  const [pushing, setPushing] = useState<boolean>(false);

  // Save As New Layout Dialog
  const saveAsDialogRef = useRef<HTMLDialogElement>(null);
  const [saveAsName, setSaveAsName] = useState<string>('');
  const [savingAsNew, setSavingAsNew] = useState<boolean>(false);

  const reqSeqRef = useRef(0);

  const layoutPluginsWithMocks = useMemo(() => {
    const seen = new Set<string>();
    const list: PluginMeta[] = [];
    for (const tile of collectTileNodes(tree)) {
      if (!tile.pluginId || seen.has(tile.pluginId)) continue;
      const p = plugins.find((item) => item.id === tile.pluginId);
      if (p && p.mockScenarios.length > 0) {
        seen.add(p.id);
        list.push(p);
      }
    }
    return list;
  }, [tree, plugins]);

  const activeScenarioMap = useMemo(() => {
    if (!useMock) return undefined;
    const map: Record<string, string> = {};
    for (const p of layoutPluginsWithMocks) {
      const configured = mockScenarioByPlugin[p.id];
      const valid = configured && p.mockScenarios.some((m) => m.id === configured);
      map[p.id] = valid ? configured : p.mockScenarios[0].id;
    }
    return map;
  }, [useMock, layoutPluginsWithMocks, mockScenarioByPlugin]);

  const runPreview = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setPreviewLoading(true);
    try {
      const res = await api.previewLayout({
        layoutId: initialLayout?.id,
        tree,
        style,
        canvas,
        useMock,
        scenarioMap: activeScenarioMap,
      });
      if (reqSeqRef.current === seq) {
        setPreview(res);
      }
    } catch (err) {
      if (reqSeqRef.current === seq) {
        notify(err instanceof Error ? err.message : String(err), true);
      }
    } finally {
      if (reqSeqRef.current === seq) {
        setPreviewLoading(false);
      }
    }
  }, [initialLayout?.id, tree, style, canvas, useMock, activeScenarioMap, notify]);

  // Debounced live WYSIWYG preview whenever tree, style, canvas, mock toggle, or plugins change
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void runPreview();
    }, 220);
    return () => window.clearTimeout(timer);
  }, [runPreview, plugins]);

  const selectedNode = useMemo(
    () => (selectedNodeId ? findNodeById(tree, selectedNodeId) : null),
    [tree, selectedNodeId]
  );

  const selectedPath = useMemo(
    () => (selectedNodeId ? findNodePath(tree, selectedNodeId) ?? [] : []),
    [tree, selectedNodeId]
  );

  const layoutGeom = useMemo(
    () => solveLayoutGeometry(tree, canvas.width, canvas.height, style),
    [tree, canvas.width, canvas.height, style]
  );

  const selectedSplitMetrics = useMemo(() => {
    if (selectedNode?.kind !== 'split') return null;
    const divider = layoutGeom.dividers.find((d) => d.splitId === selectedNode.id);
    const boundsSpan = divider
      ? selectedNode.direction === 'row'
        ? divider.boundsW
        : divider.boundsH
      : selectedNode.direction === 'row'
        ? canvas.width
        : canvas.height;
    return computeSplitPixelMetrics(boundsSpan, selectedNode.gap ?? 4, selectedNode.ratio);
  }, [selectedNode, layoutGeom, canvas.width, canvas.height]);

  const [editingPxSide, setEditingPxSide] = useState<'first' | 'second' | null>(null);
  const [pxDraft, setPxDraft] = useState<string>('');

  useEffect(() => {
    setEditingPxSide(null);
  }, [selectedNodeId]);

  const handleSplitPxChange = (side: 'first' | 'second', raw: string) => {
    setEditingPxSide(side);
    setPxDraft(raw);
    if (selectedNode?.kind !== 'split' || !selectedSplitMetrics) return;
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return;
    const n = Number(trimmed);
    if (side === 'first' && n >= selectedSplitMetrics.minFirstPx && n <= selectedSplitMetrics.maxFirstPx) {
      handleUpdateSplitRatio(selectedNode.id, splitRatioFromFirstPx(n, selectedSplitMetrics.availablePx));
    } else if (side === 'second' && n >= selectedSplitMetrics.minSecondPx && n <= selectedSplitMetrics.maxSecondPx) {
      handleUpdateSplitRatio(selectedNode.id, splitRatioFromSecondPx(n, selectedSplitMetrics.availablePx));
    }
  };

  const commitSplitPxDraft = (side: 'first' | 'second') => {
    if (selectedNode?.kind === 'split' && selectedSplitMetrics) {
      const trimmed = pxDraft.trim();
      const n = Number(trimmed);
      if (trimmed !== '' && Number.isFinite(n)) {
        const nextRatio =
          side === 'first'
            ? splitRatioFromFirstPx(n, selectedSplitMetrics.availablePx)
            : splitRatioFromSecondPx(n, selectedSplitMetrics.availablePx);
        handleUpdateSplitRatio(selectedNode.id, nextRatio);
      }
    }
    setEditingPxSide(null);
  };

  const handleSelectNode = (id: string | null) => {
    setSelectedNodeId(id);
    setSelectedFieldKey(null);
    setOpenFontDialogKey(null);
  };

  const handleSelectTextField = (tileId: string, fieldKey: string, openDialog: boolean) => {
    setSelectedNodeId(tileId);
    setSelectedFieldKey(fieldKey);
    if (openDialog) {
      setOpenFontDialogKey(fieldKey);
    }
  };

  const handleSplitTile = (tileId: string, direction: SplitDirection) => {
    const res = splitTileNode(tree, tileId, direction);
    if (!res) return;
    setTree(res.root);
    setSelectedNodeId(res.newTileId);
  };

  const handleDeleteTile = (tileId: string) => {
    const next = deleteTileNode(tree, tileId);
    if (!next) return;
    setTree(next);
    const first = collectTileNodes(next)[0];
    setSelectedNodeId(first?.id ?? null);
  };

  const handleUpdateSplitRatio = (splitId: string, ratio: number) => {
    setTree((prev) =>
      updateNodeById(prev, splitId, (n) => (n.kind === 'split' ? { ...n, ratio: normalizeSplitRatio(ratio) } : n))
    );
  };

  const handleTilePluginChange = (tileId: string, pluginId: string) => {
    const plugin = plugins.find((p) => p.id === pluginId);
    const firstTile = plugin?.tiles[0];
    setTree((prev) =>
      updateNodeById(prev, tileId, (n) => {
        if (n.kind !== 'tile') return n;
        if (!plugin || !firstTile) {
          return { ...n, pluginId: null, tileType: null, config: {} };
        }
        const nextCfg: Record<string, unknown> = {};
        for (const f of plugin.dataConfigSchema) nextCfg[f.key] = f.default;
        for (const f of firstTile.configSchema) nextCfg[f.key] = f.default;
        return {
          ...n,
          pluginId: plugin.id,
          tileType: firstTile.id,
          config: nextCfg,
        };
      })
    );
  };

  const handleTileTypeChange = (tileId: string, tileType: string) => {
    setTree((prev) =>
      updateNodeById(prev, tileId, (n) => {
        if (n.kind !== 'tile' || !n.pluginId) return n;
        const plugin = plugins.find((p) => p.id === n.pluginId);
        const tileDef = plugin?.tiles.find((t) => t.id === tileType);
        if (!plugin || !tileDef) return n;
        const nextCfg: Record<string, unknown> = {};
        for (const f of plugin.dataConfigSchema) {
          nextCfg[f.key] = n.config[f.key] ?? f.default;
        }
        for (const f of tileDef.configSchema) {
          nextCfg[f.key] = n.config[f.key] !== undefined ? n.config[f.key] : f.default;
        }
        return { ...n, tileType: tileDef.id, config: nextCfg };
      })
    );
  };

  const handleTileConfigChange = (tileId: string, nextCfg: Record<string, unknown>) => {
    setTree((prev) =>
      updateNodeById(prev, tileId, (n) => (n.kind === 'tile' ? { ...n, config: nextCfg } : n))
    );
  };

  const handleTileStylePatch = (
    tileId: string,
    patch: { padding?: Partial<TilePadding>; background?: TileBgColor }
  ) => {
    setTree((prev) =>
      updateNodeById(prev, tileId, (n) => {
        if (n.kind !== 'tile') return n;
        const cur = normalizeTileBoxStyle(n.style);
        return {
          ...n,
          style: {
            padding: { ...cur.padding, ...(patch.padding ?? {}) },
            background: patch.background ?? cur.background,
          },
        };
      })
    );
  };

  const handleCopyTileSettings = async (tileId: string) => {
    const node = findNodeById(tree, tileId);
    if (!node || node.kind !== 'tile') return;
    const payload: TileSettingsClipboardPayload = {
      type: 'epaper-hub-tile-settings',
      version: 1,
      pluginId: node.pluginId,
      tileType: node.tileType,
      config: structuredClone(node.config ?? {}),
      style: normalizeTileBoxStyle(node.style),
    };
    const json = JSON.stringify(payload);
    try {
      window.localStorage.setItem(TILE_CLIPBOARD_STORAGE_KEY, json);
    } catch {
      // ignore storage errors
    }
    let copiedToClipboard = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(json);
        copiedToClipboard = true;
      }
    } catch {
      copiedToClipboard = false;
    }
    if (!copiedToClipboard) {
      try {
        const ta = document.createElement('textarea');
        ta.value = json;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        // ignore fallback copy errors
      }
    }
    notify('Copied tile settings to clipboard');
  };

  const handlePasteTileSettings = async (tileId: string) => {
    let payload: TileSettingsClipboardPayload | null = null;
    try {
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text) payload = parseTileClipboardPayload(text);
      }
    } catch {
      // HTTP LAN origins or missing clipboard-read permission fall back to localStorage
    }
    if (!payload) {
      try {
        const stored = window.localStorage.getItem(TILE_CLIPBOARD_STORAGE_KEY);
        if (stored) payload = parseTileClipboardPayload(stored);
      } catch {
        // ignore storage errors
      }
    }
    if (!payload) {
      notify('No tile settings found in clipboard', true);
      return;
    }
    if (payload.pluginId && payload.tileType) {
      const pluginMatch = plugins.find((p) => p.id === payload.pluginId);
      const tileMatch = pluginMatch?.tiles.find((t) => t.id === payload.tileType);
      if (!pluginMatch || !tileMatch) {
        notify(`Clipboard tile "${payload.pluginId}/${payload.tileType}" is not available`, true);
        return;
      }
    }
    const nextStyle = payload.style ? normalizeTileBoxStyle(payload.style) : undefined;
    setTree((prev) =>
      updateNodeById(prev, tileId, (n) => {
        if (n.kind !== 'tile') return n;
        return {
          ...n,
          pluginId: payload.pluginId,
          tileType: payload.tileType,
          config: structuredClone(payload.config),
          ...(nextStyle ? { style: nextStyle } : {}),
        };
      })
    );
    setSelectedNodeId(tileId);
    setSelectedFieldKey(null);
    setOpenFontDialogKey(null);
    notify('Pasted tile settings');
  };

  const handleSave = async () => {
    if (!name.trim()) {
      notify('Layout name is required', true);
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        canvas,
        style,
        tree,
      };
      const res = isNew
        ? await api.createLayout(payload)
        : await api.updateLayout(initialLayout.id, payload);
      notify(`${isNew ? 'Created' : 'Saved'} layout "${res.layout.name}"`);
      onSaved(res.layout);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSaving(false);
    }
  };

  const openSaveAsNewDialog = () => {
    const trimmed = name.trim();
    const suggested =
      initialLayout && trimmed && trimmed !== initialLayout.name.trim()
        ? trimmed
        : `${trimmed || initialLayout?.name || 'Untitled Layout'} (Copy)`;
    setSaveAsName(suggested);
    saveAsDialogRef.current?.showModal();
  };

  const handleSaveAsNew = async (e: React.FormEvent) => {
    e.preventDefault();
    const newName = saveAsName.trim();
    if (!newName) {
      notify('New layout name is required', true);
      return;
    }
    setSavingAsNew(true);
    try {
      const res = await api.createLayout({
        name: newName,
        canvas,
        style,
        tree,
        ...(initialLayout?.displayOverride ? { displayOverride: initialLayout.displayOverride } : {}),
      });
      saveAsDialogRef.current?.close('saved');
      notify(`Saved as new layout "${res.layout.name}"`);
      onSaved(res.layout);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSavingAsNew(false);
    }
  };

  const handlePushPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pushMac) return;
    setPushing(true);
    try {
      const res = await api.pushLayoutPreviewToTag({
        mac: pushMac,
        layoutId: initialLayout?.id,
        canvas,
        tree,
        style,
        useMock,
        scenarioMap: activeScenarioMap,
      });
      pushDialogRef.current?.close('pushed');
      notify(`Pushed ${res.formatLabel} (${(res.payloadBytes / 1024).toFixed(1)} KB) to ${res.mac}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setPushing(false);
    }
  };

  const selectedTilePlugin =
    selectedNode?.kind === 'tile' && selectedNode.pluginId
      ? plugins.find((p) => p.id === selectedNode.pluginId)
      : undefined;
  const selectedTileDef =
    selectedNode?.kind === 'tile' && selectedTilePlugin && selectedNode.tileType
      ? selectedTilePlugin.tiles.find((t) => t.id === selectedNode.tileType)
      : undefined;

  return (
    <div className="layout-editor">
      {/* Top Toolbar */}
      <div className="layout-editor-topbar">
        <div className="layout-editor-title-group">
          <button type="button" className="btn btn-sm" onClick={onClose}>
            <ArrowLeft size={14} /> Back
          </button>
          <input
            aria-label="Layout name"
            className="layout-name-input"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Layout name…"
          />
          {initialLayout && (
            <span className="badge accent" title="Current saved layout version">
              v{initialLayout.version}
            </span>
          )}
          <span className="badge">{collectTileNodes(tree).length} tiles</span>
          {preview && (
            <span className="badge ok">
              {preview.formatLabel} · {(preview.payloadBytes / 1024).toFixed(1)} KB
            </span>
          )}
        </div>

        <div className="layout-editor-actions">
          <button type="button" className="btn btn-sm" onClick={onOpenPluginSettings}>
            <Settings2 size={14} /> Plugin Settings
          </button>
          {tags.length > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                if (!pushMac && tags[0]) setPushMac(tags[0].mac);
                pushDialogRef.current?.showModal();
              }}
            >
              <Send size={14} /> Test Push
            </button>
          )}
          {!isNew && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={openSaveAsNewDialog}
              disabled={saving || savingAsNew}
              title="Save current editor state as a brand-new layout without modifying the original"
            >
              <CopyPlus size={14} /> Save As New
            </button>
          )}
          <button type="button" className="btn btn-primary btn-sm" onClick={handleSave} disabled={saving || savingAsNew}>
            <Save size={14} /> {saving ? 'Saving…' : 'Save Layout'}
          </button>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="layout-editor-grid">
        {/* Left: Canvas + Canvas Toolbar */}
        <section
          className="layout-canvas-panel"
          onClick={(e) => {
            if (e.target === e.currentTarget) handleSelectNode(null);
          }}
        >
          <div className="canvas-toolbar">
            <div className="canvas-toolbar-group">
              <label htmlFor={`${uid}-preset`} className="sr-only">Screen Size</label>
              <select
                id={`${uid}-preset`}
                value={canvas.presetId ?? 'custom'}
                onChange={(e) => {
                  const val = e.target.value;
                  const preset = CANVAS_PRESETS.find((p) => p.id === val);
                  if (preset) {
                    setCanvas({ ...canvas, presetId: preset.id, width: preset.width, height: preset.height });
                    return;
                  }
                  const tagMatch = tags.find((t) => t.mac === val);
                  if (tagMatch) {
                    const isPortrait = tagMatch.binding.rotate % 2 === 1;
                    setCanvas({
                      ...canvas,
                      presetId: tagMatch.mac,
                      width: isPortrait ? tagMatch.height : tagMatch.width,
                      height: isPortrait ? tagMatch.width : tagMatch.height,
                      colorMode:
                        tagMatch.bpp <= 1 || tagMatch.hwColor === 'BW' || tagMatch.binding.colorMode === 'bw'
                          ? 'bw'
                          : 'bwr',
                    });
                    return;
                  }
                  setCanvas({ ...canvas, presetId: 'custom' });
                }}
              >
                {CANVAS_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
                {tags.map((t) => (
                  <option key={t.mac} value={t.mac}>
                    Tag: {t.alias || t.mac} ({t.width}×{t.height})
                  </option>
                ))}
                <option value="custom">Custom ({canvas.width}×{canvas.height})</option>
              </select>

              <button
                type="button"
                className="btn btn-sm"
                title="Swap Width / Height (Landscape ↔ Portrait)"
                onClick={() =>
                  setCanvas({ ...canvas, presetId: 'custom', width: canvas.height, height: canvas.width })
                }
              >
                <RotateCw size={13} /> {canvas.width}×{canvas.height}
              </button>

              <select
                aria-label="Color variant"
                value={canvas.colorMode}
                onChange={(e) => setCanvas({ ...canvas, colorMode: e.target.value as 'bwr' | 'bw' })}
              >
                <option value="bwr">BWR (3-Color)</option>
                <option value="bw">BW (Fast 1-bpp)</option>
              </select>
            </div>

            <div className="canvas-toolbar-group">
              <div className="filter-bar">
                <button
                  type="button"
                  className={`chip ${!useMock ? 'active' : ''}`}
                  onClick={() => setUseMock(false)}
                >
                  Live Data
                </button>
                <button
                  type="button"
                  className={`chip ${useMock ? 'active' : ''}`}
                  onClick={() => setUseMock(true)}
                >
                  Mock Data
                </button>
              </div>

              <div className="filter-bar">
                {(['fit', '1x', '2x'] as const).map((z) => (
                  <button
                    key={z}
                    type="button"
                    className={`chip ${zoom === z ? 'active' : ''}`}
                    onClick={() => setZoom(z)}
                  >
                    {z.toUpperCase()}
                  </button>
                ))}
              </div>

              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void runPreview()}
                disabled={previewLoading}
              >
                <RefreshCw size={13} />
              </button>
            </div>
          </div>

          {useMock && (
            <div className="canvas-mock-bar" aria-label="Mock Data Scenarios">
              <span className="canvas-mock-title">Mock Data</span>
              {layoutPluginsWithMocks.length === 0 ? (
                <span className="hint">Add a tile with mock scenarios to choose mock data.</span>
              ) : (
                layoutPluginsWithMocks.map((p) => {
                  const selectedId = activeScenarioMap?.[p.id] ?? p.mockScenarios[0].id;
                  const builtins = p.mockScenarios.filter((m) => !m.isCustom);
                  const saved = p.mockScenarios.filter((m) => m.isCustom);
                  return (
                    <label key={p.id} className="mock-plugin-field">
                      <span>{p.name}</span>
                      <select
                        aria-label={`Mock scenario for ${p.name}`}
                        value={selectedId}
                        onChange={(e) =>
                          setMockScenarioByPlugin((prev) => ({
                            ...prev,
                            [p.id]: e.target.value,
                          }))
                        }
                      >
                        {saved.length > 0 ? (
                          <>
                            {builtins.length > 0 && (
                              <optgroup label="Built-in Mocks">
                                {builtins.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.label}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            <optgroup label="Saved Live Snapshots">
                              {saved.map((m) => (
                                <option key={m.id} value={m.id}>
                                  Saved: {m.label}
                                </option>
                              ))}
                            </optgroup>
                          </>
                        ) : (
                          p.mockScenarios.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label}
                            </option>
                          ))
                        )}
                      </select>
                    </label>
                  );
                })
              )}
            </div>
          )}

          <LayoutTreeCanvas
            tree={tree}
            style={style}
            width={canvas.width}
            height={canvas.height}
            zoom={zoom}
            previewPngUrl={preview?.pngDataUrl ?? null}
            loading={previewLoading}
            tileStatuses={preview?.tileStatuses ?? {}}
            textHitBoxes={preview?.textHitBoxes ?? []}
            plugins={plugins}
            selectedNodeId={selectedNodeId}
            selectedFieldKey={selectedFieldKey}
            onSelectNode={handleSelectNode}
            onSelectTextField={handleSelectTextField}
            onSplitTile={handleSplitTile}
            onDeleteTile={handleDeleteTile}
            onCopyTileSettings={handleCopyTileSettings}
            onPasteTileSettings={handlePasteTileSettings}
            onUpdateSplitRatio={handleUpdateSplitRatio}
          />

          <div className="canvas-hint-bar">
            <span>Click outside tiles for Canvas settings · Hover tile for &quot;...&quot; menu · Drag dividers to resize</span>
            {preview?.warnings && preview.warnings.length > 0 && (
              <span className="badge warn">{preview.warnings[0]}</span>
            )}
          </div>
        </section>

        {/* Right: Inspector Panel with Breadcrumb Hierarchy */}
        <aside className="layout-inspector">
          <nav className="inspector-breadcrumb" aria-label="Selection hierarchy">
            <ol className="breadcrumb-list">
              {(() => {
                const crumbs: Array<{ key: string; label: string; onClick?: () => void }> = [
                  { key: 'canvas', label: 'Canvas', onClick: () => handleSelectNode(null) },
                ];
                for (const node of selectedPath) {
                  if (node.kind === 'split') {
                    crumbs.push({
                      key: node.id,
                      label: node.direction === 'row' ? 'Split (L|R)' : 'Split (T/B)',
                      onClick: () => handleSelectNode(node.id),
                    });
                  } else {
                    const p = node.pluginId ? plugins.find((x) => x.id === node.pluginId) : undefined;
                    const t = p && node.tileType ? p.tiles.find((x) => x.id === node.tileType) : undefined;
                    crumbs.push({
                      key: node.id,
                      label: t ? t.name : node.pluginId && node.tileType ? `${node.pluginId}/${node.tileType}` : 'Empty Tile',
                      onClick: () => handleSelectNode(node.id),
                    });
                  }
                }
                if (selectedNode?.kind === 'tile' && selectedFieldKey) {
                  const fieldDef = selectedTileDef?.configSchema.find((f) => f.key === selectedFieldKey);
                  crumbs.push({
                    key: `field:${selectedFieldKey}`,
                    label: fieldDef?.label ?? selectedFieldKey,
                  });
                }

                return crumbs.map((crumb, idx) => {
                  const isLast = idx === crumbs.length - 1;
                  return (
                    <li key={crumb.key} className="breadcrumb-item">
                      {idx > 0 && <ChevronRight size={12} className="breadcrumb-sep" aria-hidden="true" />}
                      {isLast || !crumb.onClick ? (
                        <span className="breadcrumb-current" aria-current="location">
                          {crumb.label}
                        </span>
                      ) : (
                        <button type="button" className="breadcrumb-btn" onClick={crumb.onClick}>
                          {crumb.label}
                        </button>
                      )}
                    </li>
                  );
                });
              })()}
            </ol>
          </nav>

          <div className="inspector-body">
            {selectedNode?.kind === 'tile' && (
              <div className="form-grid">
                {/* Split / Delete actions */}
                <div className="inspector-actions-row">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => handleSplitTile(selectedNode.id, 'row')}
                  >
                    <Columns2 size={13} /> Split L|R
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => handleSplitTile(selectedNode.id, 'column')}
                  >
                    <Rows2 size={13} /> Split T/B
                  </button>
                  {tree.kind === 'split' && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => handleDeleteTile(selectedNode.id)}
                    >
                      <Trash2 size={13} /> Delete
                    </button>
                  )}
                </div>

                {/* Plugin & Tile Type */}
                <div className="field">
                  <label htmlFor={`${uid}-tile-plugin`}>Plugin</label>
                  <select
                    id={`${uid}-tile-plugin`}
                    value={selectedNode.pluginId ?? ''}
                    onChange={(e) => handleTilePluginChange(selectedNode.id, e.target.value)}
                  >
                    <option value="">— Empty Tile —</option>
                    {plugins.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                {selectedTilePlugin && (
                  <div className="field">
                    <label htmlFor={`${uid}-tile-type`}>Tile Type</label>
                    <select
                      id={`${uid}-tile-type`}
                      value={selectedNode.tileType ?? ''}
                      onChange={(e) => handleTileTypeChange(selectedNode.id, e.target.value)}
                    >
                      {selectedTilePlugin.tiles.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                    {selectedTileDef && <span className="hint">{selectedTileDef.description}</span>}
                  </div>
                )}

                {/* Tile Appearance: 4-Sided Padding & Background Color */}
                {(() => {
                  const box = normalizeTileBoxStyle(selectedNode.style);
                  return (
                    <div className="inspector-section">
                      <div className="inspector-section-title">Tile Box Style</div>
                      <div className="field">
                        <label htmlFor={`${uid}-tile-bg`}>Background Color</label>
                        <select
                          id={`${uid}-tile-bg`}
                          value={box.background}
                          onChange={(e) =>
                            handleTileStylePatch(selectedNode.id, {
                              background: e.target.value as TileBgColor,
                            })
                          }
                        >
                          <option value="white">White Paper</option>
                          <option value="black">Black Ink</option>
                          <option value="red">Red Accent (BWR)</option>
                        </select>
                      </div>

                      <div className="field">
                        <label>Tile Padding (px)</label>
                        <div className="padding-grid-4">
                          {(['top', 'right', 'bottom', 'left'] as const).map((side) => (
                            <label key={side} className="pad-mini-field">
                              <span>{side[0].toUpperCase()}</span>
                              <input
                                type="number"
                                min={0}
                                max={32}
                                value={box.padding[side]}
                                onChange={(e) =>
                                  handleTileStylePatch(selectedNode.id, {
                                    padding: { [side]: Number(e.target.value) },
                                  })
                                }
                              />
                            </label>
                          ))}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* Plugin Data Overrides */}
                {selectedTilePlugin && selectedTilePlugin.dataConfigSchema.length > 0 && (
                  <div className="inspector-section">
                    <div className="inspector-section-head">
                      <span className="inspector-section-title">Data Source Override</span>
                      <button
                        type="button"
                        className="btn-link"
                        onClick={onOpenPluginSettings}
                      >
                        Global Defaults
                      </button>
                    </div>
                    <SchemaForm
                      schema={selectedTilePlugin.dataConfigSchema}
                      value={selectedNode.config}
                      globalDefaults={selectedTilePlugin.globalConfig}
                      pluginId={selectedTilePlugin.id}
                      recentPlacesByField={selectedTilePlugin.recentPlaces}
                      onRecentPlacesChange={
                        onRecentPlacesChange
                          ? (fieldKey, items) =>
                              onRecentPlacesChange(selectedTilePlugin.id, fieldKey, items)
                          : undefined
                      }
                      companionSchema={selectedTileDef?.configSchema}
                      onChange={(next) => handleTileConfigChange(selectedNode.id, next)}
                      notify={notify}
                    />
                  </div>
                )}

                {/* Tile Settings */}
                {selectedTileDef && selectedTileDef.configSchema.length > 0 && (
                  <div className="inspector-section">
                    <div className="inspector-section-title">Tile Settings</div>
                    <SchemaForm
                      schema={selectedTileDef.configSchema}
                      value={selectedNode.config}
                      pluginId={selectedTilePlugin?.id}
                      recentPlacesByField={selectedTilePlugin?.recentPlaces}
                      onRecentPlacesChange={
                        selectedTilePlugin && onRecentPlacesChange
                          ? (fieldKey, items) =>
                              onRecentPlacesChange(selectedTilePlugin.id, fieldKey, items)
                          : undefined
                      }
                      companionSchema={selectedTileDef.configSchema}
                      onChange={(next) => handleTileConfigChange(selectedNode.id, next)}
                      selectedFieldKey={selectedFieldKey}
                      openFontDialogKey={openFontDialogKey}
                      onSelectField={setSelectedFieldKey}
                      onFontDialogHandled={() => setOpenFontDialogKey(null)}
                      notify={notify}
                    />
                  </div>
                )}
              </div>
            )}

            {selectedNode?.kind === 'split' && selectedSplitMetrics && (() => {
              const pctLabel = (selectedNode.ratio * 100).toFixed(1).replace(/\.0$/, '');
              return (
              <div className="form-grid">
                <div className="inspector-section">
                  <div className="inspector-section-title">Split Proportion</div>
                  <div className="field">
                    <label htmlFor={`${uid}-split-ratio`}>
                      First Region Size ({pctLabel}% · {selectedSplitMetrics.firstPx} / {selectedSplitMetrics.secondPx} px)
                    </label>
                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                      <input
                        id={`${uid}-split-ratio`}
                        type="range"
                        min={selectedSplitMetrics.minFirstPx}
                        max={selectedSplitMetrics.maxFirstPx}
                        step={1}
                        value={selectedSplitMetrics.firstPx}
                        onChange={(e) => {
                          setEditingPxSide(null);
                          handleUpdateSplitRatio(
                            selectedNode.id,
                            splitRatioFromFirstPx(Number(e.target.value), selectedSplitMetrics.availablePx)
                          );
                        }}
                        style={{ flex: 1 }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setEditingPxSide(null);
                          handleUpdateSplitRatio(selectedNode.id, 0.5);
                        }}
                      >
                        50/50
                      </button>
                    </div>
                  </div>

                  <div className="field-row">
                    <div className="field">
                      <label htmlFor={`${uid}-split-first-px`}>
                        {selectedNode.direction === 'row' ? 'Left Width (px)' : 'Top Height (px)'}
                      </label>
                      <input
                        id={`${uid}-split-first-px`}
                        type="number"
                        min={selectedSplitMetrics.minFirstPx}
                        max={selectedSplitMetrics.maxFirstPx}
                        step={1}
                        value={editingPxSide === 'first' ? pxDraft : String(selectedSplitMetrics.firstPx)}
                        onFocus={() => {
                          setEditingPxSide('first');
                          setPxDraft(String(selectedSplitMetrics.firstPx));
                        }}
                        onChange={(e) => handleSplitPxChange('first', e.target.value)}
                        onBlur={() => commitSplitPxDraft('first')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitSplitPxDraft('first');
                            e.currentTarget.blur();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setEditingPxSide(null);
                            e.currentTarget.blur();
                          }
                        }}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`${uid}-split-second-px`}>
                        {selectedNode.direction === 'row' ? 'Right Width (px)' : 'Bottom Height (px)'}
                      </label>
                      <input
                        id={`${uid}-split-second-px`}
                        type="number"
                        min={selectedSplitMetrics.minSecondPx}
                        max={selectedSplitMetrics.maxSecondPx}
                        step={1}
                        value={editingPxSide === 'second' ? pxDraft : String(selectedSplitMetrics.secondPx)}
                        onFocus={() => {
                          setEditingPxSide('second');
                          setPxDraft(String(selectedSplitMetrics.secondPx));
                        }}
                        onChange={(e) => handleSplitPxChange('second', e.target.value)}
                        onBlur={() => commitSplitPxDraft('second')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitSplitPxDraft('second');
                            e.currentTarget.blur();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setEditingPxSide(null);
                            e.currentTarget.blur();
                          }
                        }}
                      />
                    </div>
                  </div>
                  <span className="hint">
                    Total {selectedSplitMetrics.totalSpan}px = {selectedSplitMetrics.firstPx}px + {selectedSplitMetrics.secondPx}px
                    {selectedSplitMetrics.gap > 0 ? ` + ${selectedSplitMetrics.gap}px gap` : ''} · Range:{' '}
                    {selectedSplitMetrics.minFirstPx}–{selectedSplitMetrics.maxFirstPx}px
                  </span>

                  <div className="field-row">
                    <div className="field">
                      <label htmlFor={`${uid}-split-dir`}>Split Direction</label>
                      <select
                        id={`${uid}-split-dir`}
                        value={selectedNode.direction}
                        onChange={(e) =>
                          setTree((prev) =>
                            updateNodeById(prev, selectedNode.id, (n) =>
                              n.kind === 'split'
                                ? { ...n, direction: e.target.value as SplitDirection }
                                : n
                            )
                          )
                        }
                      >
                        <option value="row">Left | Right (Vertical Line)</option>
                        <option value="column">Top / Bottom (Horizontal Line)</option>
                      </select>
                    </div>
                    <div className="field" style={{ justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setTree((prev) => swapSplitChildren(prev, selectedNode.id))}
                      >
                        <ArrowLeftRight size={13} /> Swap Sides
                      </button>
                    </div>
                  </div>
                </div>

                <div className="inspector-section">
                  <div className="inspector-section-title">Divider Line &amp; Split Gap</div>
                  <div className="field-row">
                    <div className="field">
                      <label htmlFor={`${uid}-div-gap`}>Split Gap (px)</label>
                      <input
                        id={`${uid}-div-gap`}
                        type="number"
                        min={0}
                        max={24}
                        value={selectedNode.gap ?? 4}
                        onChange={(e) =>
                          setTree((prev) =>
                            updateNodeById(prev, selectedNode.id, (n) =>
                              n.kind === 'split'
                                ? { ...n, gap: normalizeSplitGap(Number(e.target.value), 4) }
                                : n
                            )
                          )
                        }
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`${uid}-div-style`}>Line Style</label>
                      <select
                        id={`${uid}-div-style`}
                        value={selectedNode.dividerStyle ?? 'inherit'}
                        onChange={(e) =>
                          setTree((prev) =>
                            updateNodeById(prev, selectedNode.id, (n) =>
                              n.kind === 'split'
                                ? { ...n, dividerStyle: e.target.value as SplitDividerOverride }
                                : n
                            )
                          )
                        }
                      >
                        <option value="inherit">Inherit Layout Default ({style.dividerStyle})</option>
                        <option value="solid">Solid Line</option>
                        <option value="dashed">Dashed Line</option>
                        <option value="none">None (Hidden Gap)</option>
                      </select>
                    </div>
                  </div>

                  <div className="field-row">
                    <div className="field">
                      <label htmlFor={`${uid}-div-thick`}>Thickness</label>
                      <select
                        id={`${uid}-div-thick`}
                        value={String(selectedNode.dividerThickness ?? 1)}
                        onChange={(e) =>
                          setTree((prev) =>
                            updateNodeById(prev, selectedNode.id, (n) =>
                              n.kind === 'split'
                                ? { ...n, dividerThickness: Number(e.target.value) === 2 ? 2 : 1 }
                                : n
                            )
                          )
                        }
                      >
                        <option value="1">1 px</option>
                        <option value="2">2 px</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor={`${uid}-div-col`}>Line Color</label>
                      <select
                        id={`${uid}-div-col`}
                        value={selectedNode.dividerColor ?? 'black'}
                        onChange={(e) =>
                          setTree((prev) =>
                            updateNodeById(prev, selectedNode.id, (n) =>
                              n.kind === 'split'
                                ? { ...n, dividerColor: e.target.value as DividerColor }
                                : n
                            )
                          )
                        }
                      >
                        <option value="black">Black</option>
                        <option value="red">Red (BWR)</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>
              );
            })()}

            {!selectedNode && (
              <div className="form-grid">
                <div className="inspector-section">
                  <div className="inspector-section-title">Canvas &amp; Global Dividers</div>
                  <div className="field-row">
                    <div className="field">
                      <label htmlFor={`${uid}-c-w`}>Design Width</label>
                      <input
                        id={`${uid}-c-w`}
                        type="number"
                        min={40}
                        max={1600}
                        value={canvas.width}
                        onChange={(e) =>
                          setCanvas({ ...canvas, presetId: 'custom', width: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`${uid}-c-h`}>Design Height</label>
                      <input
                        id={`${uid}-c-h`}
                        type="number"
                        min={24}
                        max={1200}
                        value={canvas.height}
                        onChange={(e) =>
                          setCanvas({ ...canvas, presetId: 'custom', height: Number(e.target.value) })
                        }
                      />
                    </div>
                  </div>

                  <div className="field">
                    <label htmlFor={`${uid}-st-div`}>Default Divider Style</label>
                    <select
                      id={`${uid}-st-div`}
                      value={style.dividerStyle}
                      onChange={(e) =>
                        setStyle({ ...style, dividerStyle: e.target.value as 'solid' | 'dashed' | 'none' })
                      }
                    >
                      <option value="solid">Solid 1px Line</option>
                      <option value="dashed">Dashed Line</option>
                      <option value="none">None (Gap Only)</option>
                    </select>
                  </div>
                  <span className="hint">
                    Per-split gap is configured on each divider line. Tile margins are managed inside each tile&apos;s Padding settings.
                  </span>
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Test Push Dialog */}
      <dialog ref={pushDialogRef} aria-labelledby={`${uid}-push-title`}>
        <div className="dialog-head">
          <h1 id={`${uid}-push-title`}>Test Push Draft Layout</h1>
          <button type="button" className="btn btn-sm" onClick={() => pushDialogRef.current?.close('cancel')}>
            Close
          </button>
        </div>
        <form onSubmit={handlePushPreview}>
          <div className="dialog-body form-grid">
            <div className="field">
              <label htmlFor={`${uid}-push-mac`}>Destination Display</label>
              <select id={`${uid}-push-mac`} value={pushMac} onChange={(e) => setPushMac(e.target.value)} required>
                {tags.map((t) => (
                  <option key={t.mac} value={t.mac}>
                    {t.alias || t.mac} ({t.width}×{t.height} {t.hwColor})
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => pushDialogRef.current?.close('cancel')}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={pushing || !pushMac}>
              {pushing ? 'Pushing…' : 'Push Now'}
            </button>
          </div>
        </form>
      </dialog>
      {/* Save As New Layout Dialog */}
      <dialog ref={saveAsDialogRef} aria-labelledby={`${uid}-saveas-title`}>
        <div className="dialog-head">
          <h1 id={`${uid}-saveas-title`}>Save as New Layout</h1>
          <button type="button" className="btn btn-sm" onClick={() => saveAsDialogRef.current?.close('cancel')}>
            Close
          </button>
        </div>
        <form onSubmit={(e) => void handleSaveAsNew(e)}>
          <div className="dialog-body form-grid">
            <div className="field">
              <label htmlFor={`${uid}-saveas-name`}>New Layout Name</label>
              <input
                id={`${uid}-saveas-name`}
                type="text"
                required
                value={saveAsName}
                onChange={(e) => setSaveAsName(e.target.value)}
                placeholder="Enter name for the new layout…"
              />
              <span className="hint">
                Creates an independent v1 layout from your current canvas &amp; tiles without changing &ldquo;{initialLayout?.name}&rdquo;.
              </span>
            </div>
          </div>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => saveAsDialogRef.current?.close('cancel')}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={savingAsNew || !saveAsName.trim()}>
              {savingAsNew ? 'Creating…' : 'Save as New Layout'}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
