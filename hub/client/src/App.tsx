import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ExternalLink,
  Eye,
  LayoutGrid,
  Monitor,
  Moon,
  Radio,
  Settings2,
  Sun,
  Wifi,
  Zap,
} from 'lucide-react';
import type {
  ApStatusDto,
  HaStatusDto,
  LayoutDto,
  PluginMeta,
  PluginRecentPlaceDto,
  RunHistoryDto,
  TagWithBindingDto,
  TriggerDto,
} from '../../shared/types';
import { api } from './api';
import { AccessPointsView } from './components/AccessPointsView';
import { DisplaysView } from './components/DisplaysView';
import { HistoryView } from './components/HistoryView';
import { LayoutsView } from './components/LayoutsView';
import { PluginSettingsDialog } from './components/PluginSettingsDialog';
import { PreviewStudio } from './components/PreviewStudio';
import { TriggersView } from './components/TriggersView';

type TabId = 'displays' | 'layouts' | 'triggers' | 'aps' | 'preview' | 'history';

export function App() {
  const uid = useId();
  const [tab, setTab] = useState<TabId>('displays');
  const [theme, setTheme] = useState<'auto' | 'light' | 'dark'>('auto');
  const [plugins, setPlugins] = useState<PluginMeta[]>([]);
  const [layouts, setLayouts] = useState<LayoutDto[]>([]);
  const [triggers, setTriggers] = useState<TriggerDto[]>([]);
  const [tags, setTags] = useState<TagWithBindingDto[]>([]);
  const [aps, setAps] = useState<ApStatusDto[]>([]);
  const [apStatus, setApStatus] = useState<ApStatusDto | null>(null);
  const [haStatus, setHaStatus] = useState<HaStatusDto | null>(null);
  const [apPopoverOpen, setApPopoverOpen] = useState(false);
  const apPopoverRef = useRef<HTMLDivElement>(null);
  const pluginSettingsDialogRef = useRef<HTMLDialogElement>(null);

  const [runs, setRuns] = useState<RunHistoryDto[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [runsLoading, setRunsLoading] = useState(false);
  const [toast, setToast] = useState<{ msg: string; isError: boolean } | null>(null);
  const [editingLayoutId, setEditingLayoutId] = useState<string | null>(null);

  const notify = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
  }, []);

  const handlePluginRecentPlacesChange = useCallback(
    (pluginId: string, fieldKey: string, items: PluginRecentPlaceDto[]) => {
      setPlugins((prev) =>
        prev.map((p) =>
          p.id === pluginId
            ? {
                ...p,
                recentPlaces: {
                  ...(p.recentPlaces ?? {}),
                  [fieldKey]: items,
                },
              }
            : p
        )
      );
    },
    []
  );

  const handlePluginUpdated = useCallback((updated: PluginMeta) => {
    setPlugins((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4500);
    return () => window.clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (theme === 'auto') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', theme);
    }
  }, [theme]);

  const loadAll = useCallback(async () => {
    try {
      const [pRes, lRes, trRes, tRes, haRes] = await Promise.all([
        api.getPlugins(),
        api.getLayouts(),
        api.getTriggers(),
        api.getTags(),
        api.getHaStatus().catch(() => null),
      ]);
      setPlugins(pRes.plugins);
      setLayouts(lRes.layouts);
      setTriggers(trRes.triggers);
      setTags(tRes.tags);
      setAps(tRes.aps);
      setApStatus(tRes.apStatus);
      if (haRes) setHaStatus(haRes.status);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    }
  }, [notify]);

  const loadRuns = useCallback(async () => {
    setRunsLoading(true);
    try {
      const res = await api.getRuns(80);
      setRuns(res.runs);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setRunsLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadAll();
    void loadRuns();
  }, [loadAll, loadRuns]);

  const handleSyncAp = async () => {
    setSyncing(true);
    try {
      const res = await api.syncTags();
      setTags(res.tags);
      setAps(res.aps);
      setApStatus(res.apStatus);
      notify(`Synced ${res.tags.length} tag(s) across ${res.aps.filter((a) => a.enabled).length} AP(s)`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    const pop = apPopoverRef.current;
    if (!pop) return;
    const onToggle = (e: Event) => {
      const te = e as ToggleEvent;
      setApPopoverOpen(te.newState === 'open');
    };
    pop.addEventListener('toggle', onToggle);
    return () => pop.removeEventListener('toggle', onToggle);
  }, []);

  const toggleApPopover = () => {
    const pop = apPopoverRef.current as (HTMLDivElement & { togglePopover?: () => void }) | null;
    if (pop?.togglePopover) {
      pop.togglePopover();
    } else {
      setApPopoverOpen((prev) => !prev);
    }
  };

  const closeApPopover = () => {
    const pop = apPopoverRef.current as (HTMLDivElement & { hidePopover?: () => void }) | null;
    if (pop?.hidePopover && pop.matches(':popover-open')) {
      pop.hidePopover();
    } else {
      setApPopoverOpen(false);
    }
  };

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'auto' ? 'dark' : prev === 'dark' ? 'light' : 'auto'));
  };

  const activeTriggerCount = triggers.filter((i) => i.active).length;
  const enabledAps = aps.filter((a) => a.enabled);
  const onlineApsCount = enabledAps.filter((a) => a.online).length;
  const pillDotCls =
    enabledAps.length === 0 || onlineApsCount === 0
      ? 'offline'
      : onlineApsCount === enabledAps.length
        ? 'online'
        : 'warn';
  const pillLabel =
    enabledAps.length <= 1
      ? `${enabledAps[0]?.name || apStatus?.alias || 'OEPL AP'} · ${tags.length} tags`
      : `${onlineApsCount}/${enabledAps.length} APs · ${tags.length} tags`;
  const apPopoverId = `${uid}-ap-popover`;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-mark">EP</div>
            <div>
              <h1 className="brand-title">E-Paper Hub</h1>
              <div className="brand-sub">Modular Tile &amp; Split-Layout Content Service</div>
            </div>
          </div>

          <div className="topbar-actions">
            {haStatus?.configured && (
              <button
                type="button"
                className="ap-pill"
                onClick={() => pluginSettingsDialogRef.current?.showModal()}
                title={haStatus.lastError || haStatus.url || 'Home Assistant'}
              >
                <span className={`dot ${haStatus.connected ? 'online' : haStatus.connecting ? 'warn' : 'offline'}`} />
                <Wifi size={12} aria-hidden="true" />
                <span>
                  {haStatus.connected ? `HA · ${haStatus.entityCount}` : 'HA Offline'}
                </span>
              </button>
            )}
            {activeTriggerCount > 0 && (
              <button
                type="button"
                className="badge err"
                style={{ cursor: 'pointer', border: 'none' }}
                title="One or more triggers are currently active"
                onClick={() => setTab('triggers')}
              >
                <Zap size={13} /> {activeTriggerCount} Trigger{activeTriggerCount > 1 ? 's' : ''} Active
              </button>
            )}
            <div className="ap-pill-wrap">
              <button
                type="button"
                className="ap-pill"
                aria-expanded={apPopoverOpen}
                aria-controls={apPopoverId}
                onClick={toggleApPopover}
                title={apStatus?.error || apStatus?.hw || 'OEPL Access Points'}
              >
                <span className={`dot ${pillDotCls}`} />
                <span>{pillLabel}</span>
                <ChevronDown size={13} aria-hidden="true" />
              </button>

              <div
                ref={apPopoverRef}
                id={apPopoverId}
                popover="auto"
                className="ap-popover"
                aria-label="Access Point Status"
              >
                <div className="ap-popover-head">
                  <strong>Access Points ({onlineApsCount}/{enabledAps.length} online)</strong>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      closeApPopover();
                      setTab('aps');
                    }}
                  >
                    Manage APs
                  </button>
                </div>

                {aps.length === 0 ? (
                  <div className="mono">No Access Points configured.</div>
                ) : (
                  <div className="ap-popover-list">
                    {aps.map((ap) => (
                      <div className="ap-popover-item" key={ap.id}>
                        <div className="ap-popover-info">
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                            <span className={`dot ${!ap.enabled ? '' : ap.online ? 'online' : 'offline'}`} />
                            <strong>{ap.name}</strong>
                          </div>
                          <div className="mono">
                            {!ap.enabled
                              ? 'Disabled'
                              : ap.online
                                ? `Ch ${ap.channel} · ${ap.activeTags} active / ${ap.tags} seen`
                                : ap.error || 'Offline'}
                          </div>
                        </div>
                        {(ap.apUiUrl || ap.apUrl) && (
                          <a
                            className="btn btn-sm"
                            href={ap.apUiUrl || ap.apUrl}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Open console for ${ap.name}`}
                          >
                            Console <ExternalLink size={12} />
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              className="btn btn-sm"
              onClick={() => pluginSettingsDialogRef.current?.showModal()}
              title="Plugin Global Settings"
            >
              <Settings2 size={14} />
              <span>Plugins</span>
            </button>

            <button type="button" className="btn btn-sm" onClick={toggleTheme} title="Cycle theme">
              {theme === 'dark' ? <Moon size={14} /> : <Sun size={14} />}
              <span>{theme === 'auto' ? 'Auto' : theme === 'dark' ? 'Dark' : 'Light'}</span>
            </button>
          </div>
        </div>

        <nav className="nav-tabs" role="tablist" aria-label="Primary navigation">
          <button
            type="button"
            role="tab"
            className="nav-tab"
            aria-selected={tab === 'displays'}
            onClick={() => setTab('displays')}
          >
            <Monitor size={15} /> Displays ({tags.length})
          </button>
          <button
            type="button"
            role="tab"
            className="nav-tab"
            aria-selected={tab === 'layouts'}
            onClick={() => setTab('layouts')}
          >
            <LayoutGrid size={15} /> Layouts ({layouts.length})
          </button>
          <button
            type="button"
            role="tab"
            className="nav-tab"
            aria-selected={tab === 'triggers'}
            onClick={() => setTab('triggers')}
          >
            <Zap size={15} /> Triggers ({triggers.length})
          </button>
          <button
            type="button"
            role="tab"
            className="nav-tab"
            aria-selected={tab === 'aps'}
            onClick={() => setTab('aps')}
          >
            <Radio size={15} /> Access Points ({aps.length})
          </button>
          <button
            type="button"
            role="tab"
            className="nav-tab"
            aria-selected={tab === 'preview'}
            onClick={() => setTab('preview')}
          >
            <Eye size={15} /> Preview Studio
          </button>
          <button
            type="button"
            role="tab"
            className="nav-tab"
            aria-selected={tab === 'history'}
            onClick={() => {
              setTab('history');
              void loadRuns();
            }}
          >
            <Activity size={15} /> Activity Logs
          </button>
        </nav>
      </header>

      <main className="main-content">
        {tab === 'displays' && (
          <DisplaysView
            tags={tags}
            aps={aps}
            layouts={layouts}
            triggers={triggers}
            syncing={syncing}
            onSync={handleSyncAp}
            onRefresh={() => void loadAll()}
            onEditLayout={(layoutId) => {
              setEditingLayoutId(layoutId);
              setTab('layouts');
            }}
            notify={notify}
          />
        )}

        {tab === 'layouts' && (
          <LayoutsView
            plugins={plugins}
            layouts={layouts}
            tags={tags}
            editingLayoutId={editingLayoutId}
            onSelectEditLayout={setEditingLayoutId}
            onRefresh={() => {
              void loadAll();
              void loadRuns();
            }}
            onOpenPluginSettings={() => pluginSettingsDialogRef.current?.showModal()}
            onRecentPlacesChange={handlePluginRecentPlacesChange}
            notify={notify}
          />
        )}

        {tab === 'triggers' && (
          <TriggersView
            triggers={triggers}
            tags={tags}
            onRefresh={() => {
              void loadAll();
              void loadRuns();
            }}
            notify={notify}
          />
        )}

        {tab === 'aps' && (
          <AccessPointsView
            aps={aps}
            tags={tags}
            syncing={syncing}
            onSyncAll={handleSyncAp}
            onRefresh={() => void loadAll()}
            notify={notify}
          />
        )}

        {tab === 'preview' && (
          <PreviewStudio
            plugins={plugins}
            onOpenPluginSettings={() => pluginSettingsDialogRef.current?.showModal()}
            onRecentPlacesChange={handlePluginRecentPlacesChange}
            onPluginUpdated={handlePluginUpdated}
            notify={notify}
          />
        )}

        {tab === 'history' && <HistoryView runs={runs} loading={runsLoading} onRefresh={() => void loadRuns()} />}
      </main>

      <PluginSettingsDialog
        dialogRef={pluginSettingsDialogRef}
        plugins={plugins}
        haStatus={haStatus}
        onSaved={() => void loadAll()}
        onRecentPlacesChange={handlePluginRecentPlacesChange}
        notify={notify}
      />

      {toast && (
        <div role="status" aria-live="polite" className={`toast ${toast.isError ? 'error' : ''}`}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}
