import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Copy, History, Pencil, Play, Plus, RotateCcw, Send, Settings2, Trash2 } from 'lucide-react';
import type {
  LayoutDisplayedContentDto,
  LayoutDto,
  LayoutVersionDto,
  PluginMeta,
  PluginRecentPlaceDto,
  TagWithBindingDto,
} from '../../../shared/types';
import { api, withApiBase } from '../api';
import { formatLabelBadgeClass, formatPayloadSize } from '../utils/pushFormat';
import { LayoutEditor } from './LayoutEditor';
import { PushSplitButton } from './PushSplitButton';

interface LayoutsViewProps {
  plugins: PluginMeta[];
  layouts: LayoutDto[];
  tags: TagWithBindingDto[];
  editingLayoutId: string | null;
  onSelectEditLayout: (id: string | null) => void;
  onRefresh: () => void;
  onOpenPluginSettings: () => void;
  onRecentPlacesChange?: (pluginId: string, fieldKey: string, items: PluginRecentPlaceDto[]) => void;
  notify: (msg: string, isError?: boolean) => void;
}

export function LayoutsView({
  plugins,
  layouts,
  tags,
  editingLayoutId,
  onSelectEditLayout,
  onRefresh,
  onOpenPluginSettings,
  onRecentPlacesChange,
  notify,
}: LayoutsViewProps) {
  const uid = useId();
  const [creatingNew, setCreatingNew] = useState(false);
  const [savedLayoutFallback, setSavedLayoutFallback] = useState<LayoutDto | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Per-(layoutId:version) preview state so newly generated mock previews show immediately
  const [layoutOverrides, setLayoutOverrides] = useState<Record<string, LayoutDto>>({});
  const [previewLoadingKeys, setPreviewLoadingKeys] = useState<Record<string, boolean>>({});
  const [previewErrorKeys, setPreviewErrorKeys] = useState<Record<string, string>>({});
  const requestedKeysRef = useRef<Set<string>>(new Set());

  // Layout History & Versions modal
  const historyDialogRef = useRef<HTMLDialogElement>(null);
  const [historyLayout, setHistoryLayout] = useState<LayoutDto | null>(null);
  const [historyVersions, setHistoryVersions] = useState<LayoutVersionDto[]>([]);
  const [historyItems, setHistoryItems] = useState<LayoutDisplayedContentDto[]>([]);
  const [historyFilterVersion, setHistoryFilterVersion] = useState<number | 'all'>('all');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [restoringVersion, setRestoringVersion] = useState<number | null>(null);
  const [busyHistoryKey, setBusyHistoryKey] = useState<string | null>(null);

  const editingLayout = editingLayoutId
    ? layouts.find((l) => l.id === editingLayoutId) ??
      (savedLayoutFallback?.id === editingLayoutId ? savedLayoutFallback : null)
    : null;

  const getEffectiveLayout = useCallback(
    (layout: LayoutDto): LayoutDto => {
      const key = `${layout.id}:v${layout.version}`;
      const override = layoutOverrides[key];
      if (!override || override.version !== layout.version) return layout;
      if (layout.latestPreview && !override.latestPreview) return layout;
      return {
        ...layout,
        latestPreview: override.latestPreview ?? layout.latestPreview,
        displayedContentCount: Math.max(layout.displayedContentCount, override.displayedContentCount),
        currentVersionDisplayedCount: Math.max(
          layout.currentVersionDisplayedCount,
          override.currentVersionDisplayedCount
        ),
        versionCount: Math.max(layout.versionCount, override.versionCount),
      };
    },
    [layoutOverrides]
  );

  const ensurePreviewForLayout = useCallback(async (layout: LayoutDto) => {
    const key = `${layout.id}:v${layout.version}`;
    setPreviewLoadingKeys((prev) => ({ ...prev, [key]: true }));
    setPreviewErrorKeys((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      const res = await api.ensureLayoutPreview(layout.id);
      const resKey = `${res.layout.id}:v${res.layout.version}`;
      setLayoutOverrides((prev) => ({ ...prev, [resKey]: res.layout }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPreviewErrorKeys((prev) => ({ ...prev, [key]: msg }));
    } finally {
      setPreviewLoadingKeys((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }, []);

  useEffect(() => {
    if (creatingNew || editingLayout) return;
    for (const rawLayout of layouts) {
      const effective = getEffectiveLayout(rawLayout);
      if (effective.latestPreview) continue;
      const key = `${rawLayout.id}:v${rawLayout.version}`;
      if (requestedKeysRef.current.has(key)) continue;
      requestedKeysRef.current.add(key);
      void ensurePreviewForLayout(rawLayout);
    }
  }, [layouts, creatingNew, editingLayout, getEffectiveLayout, ensurePreviewForLayout]);

  useEffect(() => {
    const dlg = historyDialogRef.current;
    if (!dlg) return;
    const onClose = () => {
      dlg.returnValue = '';
    };
    dlg.addEventListener('close', onClose);
    return () => dlg.removeEventListener('close', onClose);
  }, []);

  const loadHistory = useCallback(
    async (layoutId: string, filterVersion: number | 'all') => {
      setHistoryLoading(true);
      try {
        const res = await api.getLayoutHistory(layoutId, {
          version: filterVersion === 'all' ? undefined : filterVersion,
          limit: 80,
        });
        setHistoryItems(res.items);
        setHistoryVersions(res.versions);
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), true);
      } finally {
        setHistoryLoading(false);
      }
    },
    [notify]
  );

  const openHistoryModal = (layout: LayoutDto) => {
    const effective = getEffectiveLayout(layout);
    setHistoryLayout(effective);
    setHistoryFilterVersion('all');
    setHistoryItems([]);
    setHistoryVersions([]);
    historyDialogRef.current?.showModal();
    void loadHistory(effective.id, 'all');
  };

  const handleSelectHistoryVersion = (nextVersion: number | 'all') => {
    if (!historyLayout) return;
    setHistoryFilterVersion(nextVersion);
    void loadHistory(historyLayout.id, nextVersion);
  };

  const handleRestoreVersion = async (layout: LayoutDto, targetVersion: number) => {
    const nextVersion = layout.version + 1;
    if (
      !window.confirm(
        `Restore "${layout.name}" to v${targetVersion}? This will create a new version v${nextVersion} without deleting existing history.`
      )
    ) {
      return;
    }
    setRestoringVersion(targetVersion);
    try {
      const res = await api.restoreLayoutVersion(layout.id, targetVersion);
      notify(`Restored "${res.layout.name}" from v${targetVersion} as v${res.layout.version}`);
      historyDialogRef.current?.close('restored');
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setRestoringVersion(null);
    }
  };

  const handlePushHistoryItem = async (
    targetTag: TagWithBindingDto,
    payloadHash: string,
    mode: 'full' | 'selective'
  ) => {
    const label = targetTag.alias || targetTag.mac;
    setBusyHistoryKey(`${targetTag.mac}:${payloadHash}`);
    try {
      const { detail } = await api.pushTagBlob(targetTag.mac, payloadHash, mode);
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
      setBusyHistoryKey(null);
    }
  };

  if (creatingNew || editingLayout) {
    return (
      <LayoutEditor
        key={creatingNew ? 'new-layout' : editingLayout?.id}
        initialLayout={creatingNew ? null : editingLayout}
        plugins={plugins}
        tags={tags}
        onClose={() => {
          setCreatingNew(false);
          setSavedLayoutFallback(null);
          onSelectEditLayout(null);
        }}
        onSaved={(saved) => {
          setCreatingNew(false);
          setSavedLayoutFallback(saved);
          onSelectEditLayout(saved.id);
          onRefresh();
        }}
        onOpenPluginSettings={onOpenPluginSettings}
        onRecentPlacesChange={onRecentPlacesChange}
        notify={notify}
      />
    );
  }

  const handleRun = async (layout: LayoutDto, force: boolean) => {
    setBusyId(layout.id);
    try {
      const res = await api.runLayout(layout.id, force);
      notify(`${layout.name}: ${res.status}${res.summary ? ` — ${res.summary}` : ''}`);
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyId(null);
    }
  };

  const handleDuplicate = async (layout: LayoutDto) => {
    setBusyId(layout.id);
    try {
      const res = await api.createLayout({
        name: `${layout.name} (Copy)`,
        canvas: layout.canvas,
        style: layout.style,
        tree: layout.tree,
        displayOverride: layout.displayOverride,
      });
      notify(`Duplicated "${res.layout.name}"`);
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (layout: LayoutDto) => {
    if (!window.confirm(`Delete layout "${layout.name}"? Bound tags will become unbound.`)) return;
    setBusyId(layout.id);
    try {
      await api.deleteLayout(layout.id);
      notify(`Deleted "${layout.name}"`);
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyId(null);
    }
  };

  const selectedVersionMeta =
    historyFilterVersion === 'all'
      ? null
      : historyVersions.find((v) => v.version === historyFilterVersion) ?? null;
  const totalHistoryAcrossVersions = historyVersions.reduce((sum, v) => sum + v.displayedCount, 0);

  return (
    <div>
      <div className="section-header">
        <div>
          <h2 className="section-title">Layouts ({layouts.length})</h2>
          <p className="section-subtitle">
            Versioned multi-tile layouts with previews from the current version&apos;s displayed history (or auto-generated mock data).
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={onOpenPluginSettings}>
            <Settings2 size={15} /> Plugin Settings
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              onSelectEditLayout(null);
              setCreatingNew(true);
            }}
          >
            <Plus size={15} /> New Layout
          </button>
        </div>
      </div>

      <div className="cards-grid">
        {layouts.map((rawLayout) => {
          const l = getEffectiveLayout(rawLayout);
          const key = `${l.id}:v${l.version}`;
          const isGenerating = Boolean(previewLoadingKeys[key]);
          const previewError = previewErrorKeys[key];
          const latest = l.latestPreview;

          return (
            <article className="card" key={l.id}>
              <div className="card-head">
                <div>
                  <h3 className="card-title">{l.name}</h3>
                  <div className="mono">
                    {l.canvas.width}×{l.canvas.height} {l.canvas.colorMode.toUpperCase()} · {l.tileCount} tile(s) ·{' '}
                    {l.boundCount} main tag(s)
                    {l.triggerRefCount > 0 ? ` · ${l.triggerRefCount} trigger ref(s)` : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <span className="badge accent" title={`${l.versionCount} saved version(s)`}>
                    v{l.version}
                  </span>
                  {latest ? (
                    latest.isMock ? (
                      <span className="badge warn" title="Auto-generated using mocked plugin data">
                        Mock Preview
                      </span>
                    ) : (
                      <span className="badge ok" title="Latest image displayed on a physical tag">
                        Displayed
                      </span>
                    )
                  ) : isGenerating ? (
                    <span className="badge">Generating…</span>
                  ) : previewError ? (
                    <span className="badge err">Preview Error</span>
                  ) : (
                    <span className="badge">Pending</span>
                  )}
                </div>
              </div>

              <button
                type="button"
                className="layout-card-preview-btn"
                onClick={() => openHistoryModal(l)}
                title="View displayed content history and versions"
              >
                <div className="epd-frame">
                  {latest ? (
                    <img
                      src={withApiBase(latest.pngUrl)}
                      alt={`Preview for ${l.name} (v${l.version})`}
                      loading="lazy"
                    />
                  ) : previewError ? (
                    <div className="epd-placeholder">
                      <div>Failed to generate preview: {previewError}</div>
                    </div>
                  ) : (
                    <div className="epd-placeholder">Generating mocked preview…</div>
                  )}
                </div>
              </button>

              {previewError && !latest && (
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isGenerating}
                    onClick={() => {
                      requestedKeysRef.current.add(key);
                      void ensurePreviewForLayout(l);
                    }}
                  >
                    Retry Preview
                  </button>
                </div>
              )}

              {latest && (
                <div className="mono" title={latest.displayedAt}>
                  {latest.isMock
                    ? `Mock preview · ${new Date(latest.displayedAt).toLocaleString()}`
                    : `Displayed on ${latest.tagAlias || latest.mac || 'tag'} · ${new Date(latest.displayedAt).toLocaleString()}`}
                </div>
              )}

              {l.tileSummary.length > 0 && (
                <div className="meta-row">
                  {l.tileSummary.map((s, idx) => (
                    <span key={`${s}-${idx}`} className="badge">
                      {s}
                    </span>
                  ))}
                </div>
              )}

              {l.lastSummary && (
                <div className="mono" title={l.lastRunAt || undefined}>
                  Last run: {l.lastSummary}
                </div>
              )}

              {l.lastError && (
                <div className="badge warn" style={{ borderRadius: 8, padding: '0.35rem 0.55rem' }}>
                  {l.lastError}
                </div>
              )}

              <div className="card-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => onSelectEditLayout(l.id)}
                >
                  <Pencil size={13} /> Edit Layout
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => openHistoryModal(l)}
                  title="Browse displayed content history and restore previous versions"
                >
                  <History size={13} /> History ({l.displayedContentCount})
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busyId === l.id}
                  onClick={() => handleRun(l, false)}
                  title="Run main-bound tags (skips if data unchanged)"
                >
                  <Play size={13} /> Run
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busyId === l.id}
                  onClick={() => handleRun(l, true)}
                  title="Force push to main-bound tags"
                >
                  <Send size={13} /> Force
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busyId === l.id}
                  onClick={() => handleDuplicate(l)}
                  title="Duplicate layout"
                >
                  <Copy size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={busyId === l.id}
                  onClick={() => handleDelete(l)}
                  title="Delete layout"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </article>
          );
        })}
      </div>

      {/* Layout Displayed Content History & Version Restore Modal */}
      <dialog ref={historyDialogRef} className="wide" aria-labelledby={`${uid}-layout-hist-title`}>
        <div className="dialog-head">
          <h1 id={`${uid}-layout-hist-title`}>
            Layout History — {historyLayout?.name}
            {historyLayout ? ` (v${historyLayout.version})` : ''}
          </h1>
          <button
            type="button"
            className="btn btn-sm"
            autoFocus
            onClick={() => historyDialogRef.current?.close('close')}
          >
            Close
          </button>
        </div>

        <div className="dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          {historyVersions.length > 0 && (
            <div className="filter-bar" role="group" aria-label="Filter by layout version">
              <button
                type="button"
                className={`chip ${historyFilterVersion === 'all' ? 'active' : ''}`}
                onClick={() => handleSelectHistoryVersion('all')}
              >
                All versions ({totalHistoryAcrossVersions})
              </button>
              {historyVersions.map((ver) => (
                <button
                  key={ver.version}
                  type="button"
                  className={`chip ${historyFilterVersion === ver.version ? 'active' : ''}`}
                  onClick={() => handleSelectHistoryVersion(ver.version)}
                >
                  v{ver.version}
                  {historyLayout && ver.version === historyLayout.version ? ' (Current)' : ''} ({ver.displayedCount})
                </button>
              ))}
            </div>
          )}

          {selectedVersionMeta && historyLayout && (
            <div className="version-summary-bar">
              <div className="version-summary-meta">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <strong>
                    v{selectedVersionMeta.version}: {selectedVersionMeta.name}
                  </strong>
                  {selectedVersionMeta.version === historyLayout.version && (
                    <span className="badge accent">Current</span>
                  )}
                  {selectedVersionMeta.restoredFromVersion !== null && (
                    <span className="badge">Restored from v{selectedVersionMeta.restoredFromVersion}</span>
                  )}
                </div>
                <div className="mono">
                  {selectedVersionMeta.canvas.width}×{selectedVersionMeta.canvas.height}{' '}
                  {selectedVersionMeta.canvas.colorMode.toUpperCase()} · Saved{' '}
                  {new Date(selectedVersionMeta.createdAt).toLocaleString()} ·{' '}
                  {selectedVersionMeta.displayedCount} recorded image(s)
                </div>
              </div>

              {selectedVersionMeta.version !== historyLayout.version && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={restoringVersion === selectedVersionMeta.version}
                  onClick={() => void handleRestoreVersion(historyLayout, selectedVersionMeta.version)}
                >
                  <RotateCcw size={13} />{' '}
                  {restoringVersion === selectedVersionMeta.version
                    ? 'Restoring…'
                    : `Restore v${selectedVersionMeta.version} as v${historyLayout.version + 1}`}
                </button>
              )}
            </div>
          )}

          {historyLoading ? (
            <div className="epd-placeholder">Loading layout displayed history…</div>
          ) : historyItems.length === 0 ? (
            <div className="epd-placeholder">
              No displayed content recorded for this selection yet.
            </div>
          ) : (
            <div className="history-grid">
              {historyItems.map((item) => (
                <div className="card" key={item.id} style={{ padding: '0.75rem' }}>
                  <div className="epd-frame" style={{ minHeight: 110, padding: 6 }}>
                    <img
                      src={withApiBase(item.blob.pngUrl)}
                      alt={`Layout v${item.layoutVersion} content ${item.payloadHash}`}
                      loading="lazy"
                    />
                  </div>
                  <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                    <span className="badge accent">v{item.layoutVersion}</span>
                    {item.isMock ? (
                      <span className="badge warn">Mock Preview</span>
                    ) : (
                      <span className="badge ok">{item.trigger}</span>
                    )}
                  </div>
                  <div className="mono">{new Date(item.displayedAt).toLocaleString()}</div>
                  {!item.isMock && (item.tagAlias || item.mac) && (
                    <div className="mono">
                      Tag: {item.tagAlias || item.mac}
                      {item.apName ? ` @ ${item.apName}` : ''}
                    </div>
                  )}
                  <div className="meta-row">
                    <span className={formatLabelBadgeClass(item.blob.formatLabel)}>
                      {item.blob.formatLabel}
                    </span>
                    <span>{formatPayloadSize(item.blob.payloadBytes)}</span>
                  </div>
                  <div className="mono" title={item.payloadHash}>
                    md5: {item.payloadHash.slice(0, 12)}…
                  </div>
                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    {(() => {
                      const targetTag = !item.isMock && item.mac
                        ? tags.find((t) => t.mac === item.mac)
                        : undefined;
                      if (!targetTag) return null;
                      return (
                        <PushSplitButton
                          tag={targetTag}
                          label="Push"
                          disabled={busyHistoryKey !== null}
                          onPush={(mode) => void handlePushHistoryItem(targetTag, item.payloadHash, mode)}
                        />
                      );
                    })()}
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
